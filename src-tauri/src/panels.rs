//! Panels: a list with buttons that a program draws beside a task (`termic
//! panel`). They live as long as the app, never on disk: the program that
//! draws one sends it again when it connects. See docs/panels.md.
//!
//! A press is a Tauri command and no CLI verb or MCP tool, so an agent can
//! draw a question but never answer one.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{LazyLock, Mutex};
use termic_proto::{Panel, PanelEvent};

pub static PANELS: LazyLock<Panels> = LazyLock::new(Panels::default);

/// Every panel, by the task it is drawn beside.
#[derive(Default)]
pub struct Panels(Mutex<HashMap<String, Slot>>);

#[derive(Default)]
struct Slot {
    /// To the program, while one is connected.
    program: Option<Sender<PanelEvent>>,
    /// Whether `panel` is this program's, not one from before it.
    drawn: bool,
    /// Items pressed since the last list.
    pending: Vec<String>,
    panel: Option<Panel>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PanelView {
    pub connected: bool,
    pub pending: Vec<String>,
    pub panel: Panel,
}

#[derive(Clone, Serialize)]
struct Changed<'a> {
    owner: &'a str,
    view: Option<PanelView>,
}

impl Slot {
    fn view(&self) -> Option<PanelView> {
        let panel = self.panel.clone()?;
        Some(PanelView { connected: self.drawn, pending: self.pending.clone(), panel })
    }

    /// Change it, and tell the windows when that shows.
    fn change(&mut self, owner: &str, f: impl FnOnce(&mut Slot)) {
        let before = self.view();
        f(self);
        let view = self.view();
        if view != before {
            // Under the lock, so that windows hear changes in order.
            crate::server_projects::emit_all("panels://changed", Changed { owner, view });
        }
    }
}

const STALE: &str = "stale";

impl Panels {
    /// Take the panel beside `owner`, unless another program has it.
    /// `set` and `disconnect` are for the program that got in.
    pub fn connect(&self, owner: &str) -> Result<Receiver<PanelEvent>, String> {
        let mut slots = self.0.lock().unwrap();
        let slot = slots.entry(owner.into()).or_default();
        if slot.program.is_some() {
            return Err("another program is already drawing this task's panel".into());
        }
        let (tx, rx) = channel();
        // What is left from before stays to read until the first list.
        *slot = Slot { program: Some(tx), panel: slot.panel.take(), ..Slot::default() };
        Ok(rx)
    }

    /// Show this list in place of the last one.
    pub fn set(&self, owner: &str, panel: Panel) {
        self.0.lock().unwrap().entry(owner.into()).or_default().change(owner, |slot| {
            slot.drawn = true;
            slot.pending.clear();
            slot.panel = Some(panel);
        });
    }

    /// The program is gone. Its list stays to read, if there is one.
    pub fn disconnect(&self, owner: &str) {
        let mut slots = self.0.lock().unwrap();
        let Some(slot) = slots.get_mut(owner) else { return };
        slot.change(owner, |slot| {
            *slot = Slot { panel: slot.panel.take().filter(|p| !p.sections.is_empty()), ..Slot::default() };
        });
        if slot.panel.is_none() {
            slots.remove(owner);
        }
    }

    /// Pass a press on, once for each item. "stale" when the button is not one
    /// the person can have seen.
    pub fn press(&self, owner: &str, item: &str, version: &str, button: &str) -> Result<(), String> {
        let mut slots = self.0.lock().unwrap();
        let slot = slots.get_mut(owner).filter(|slot| slot.drawn).ok_or(STALE)?;
        let shown = slot.panel.iter().flat_map(|p| &p.sections).flat_map(|s| &s.items).any(|i| {
            i.id == item && i.version == version && i.buttons.iter().any(|b| b.id == button)
        });
        if !shown {
            return Err(STALE.into());
        }
        if slot.pending.iter().any(|p| p == item) {
            return Ok(());
        }
        let press = PanelEvent::Press { item: item.into(), version: version.into(), button: button.into() };
        slot.program.as_ref().and_then(|tx| tx.send(press).ok()).ok_or(STALE)?;
        slot.change(owner, |slot| slot.pending.push(item.into()));
        Ok(())
    }

    pub fn all(&self) -> HashMap<String, PanelView> {
        self.0.lock().unwrap().iter().filter_map(|(owner, slot)| Some((owner.clone(), slot.view()?))).collect()
    }
}

#[tauri::command]
pub async fn panels_all() -> HashMap<String, PanelView> {
    PANELS.all()
}

#[tauri::command]
pub async fn panel_press(owner: String, item: String, version: String, button: String) -> Result<(), String> {
    PANELS.press(&owner, &item, &version, &button)
}

#[cfg(test)]
mod tests {
    use super::*;
    use termic_proto::{PanelButton, PanelItem, PanelSection, PanelTask};

    fn asking(version: &str) -> Panel {
        let item = PanelItem {
            id: "a1".into(),
            version: version.into(),
            text: "Go ahead with the plan?".into(),
            buttons: vec![PanelButton { id: "yes".into(), label: "Approve".into() }],
            tasks: vec![PanelTask { task: Some("coder".into()), label: "Coder".into(), ..Default::default() }],
            ..Default::default()
        };
        Panel { title: "Coordinator".into(), note: None, sections: vec![PanelSection { title: "Needs you".into(), items: vec![item] }] }
    }

    #[test]
    fn a_press_reaches_the_program_that_drew_the_button() {
        let p = Panels::default();
        let rx = p.connect("lead").unwrap();
        p.set("lead", asking("n1"));
        p.press("lead", "a1", "n1", "yes").unwrap();
        assert_eq!(rx.try_recv().unwrap(), PanelEvent::Press { item: "a1".into(), version: "n1".into(), button: "yes".into() });
        let v = &p.all()["lead"];
        assert!(v.connected);
        assert_eq!(v.pending, ["a1"], "every window shows it as sent");
        // A second click, from here or another window, sends nothing more, and
        // is no error: the window would say that nothing was sent at all.
        p.press("lead", "a1", "n1", "yes").unwrap();
        assert!(rx.try_recv().is_err());
        // The program's next list answers it, even with the same question.
        p.set("lead", asking("n1"));
        assert!(p.all()["lead"].pending.is_empty());
        p.press("lead", "a1", "n1", "yes").unwrap();
    }

    #[test]
    fn a_press_on_what_is_no_longer_shown_is_stale() {
        let p = Panels::default();
        assert_eq!(p.press("lead", "a1", "n1", "yes").unwrap_err(), "stale", "no panel at all");
        let rx = p.connect("lead").unwrap();
        assert_eq!(p.press("lead", "a1", "n1", "yes").unwrap_err(), "stale", "nothing drawn yet");
        p.set("lead", asking("n2"));
        for (item, version, button) in [("a1", "n1", "yes"), ("a2", "n2", "yes"), ("a1", "n2", "no")] {
            assert_eq!(p.press("lead", item, version, button).unwrap_err(), "stale", "{item} {version} {button}");
        }
        assert!(rx.try_recv().is_err(), "none of them reached the program");
    }

    #[test]
    fn one_program_owns_a_panel_until_it_leaves() {
        let p = Panels::default();
        let _rx = p.connect("lead").unwrap();
        p.set("lead", asking("n1"));
        assert!(p.connect("lead").unwrap_err().contains("already"));
        assert!(p.connect("other").is_ok(), "another task has its own");
        // Gone: what it drew stays to read, with nothing to press.
        p.disconnect("lead");
        let v = p.all().remove("lead").unwrap();
        assert!(!v.connected);
        assert_eq!(v.panel, asking("n1"));
        assert_eq!(p.press("lead", "a1", "n1", "yes").unwrap_err(), "stale");
        // Back: the old list stays, still not to press, until the new one.
        let rx = p.connect("lead").unwrap();
        assert_eq!(p.all()["lead"].panel, asking("n1"));
        assert_eq!(p.press("lead", "a1", "n1", "yes").unwrap_err(), "stale", "this program never drew it");
        p.set("lead", asking("n3"));
        p.press("lead", "a1", "n3", "yes").unwrap();
        assert!(rx.try_recv().is_ok());
    }

    #[test]
    fn a_program_that_never_drew_anything_leaves_nothing_behind() {
        let p = Panels::default();
        let _rx = p.connect("lead").unwrap();
        assert!(p.all().is_empty(), "nothing to show before its first list");
        p.disconnect("lead");
        assert!(p.all().is_empty());
        assert!(p.connect("lead").is_ok());
    }

    #[test]
    fn an_empty_list_takes_the_panel_away() {
        let p = Panels::default();
        let _rx = p.connect("lead").unwrap();
        p.set("lead", asking("n1"));
        p.set("lead", Panel { title: "Coordinator".into(), ..Default::default() });
        assert!(p.all()["lead"].panel.sections.is_empty(), "still there while its program is");
        p.disconnect("lead");
        assert!(p.all().is_empty(), "and gone with it: nothing was left to read");
    }
}
