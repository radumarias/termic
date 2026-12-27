//! `termic panel`: stdin and stdout wired to a task's panel. Whole panels go
//! in, a line each, and what the person presses comes out.

use crate::client::{lost, reply_to_result, Conn};
use crate::{CliError, Output};
use std::io::{BufRead, Write};
use std::net::Shutdown;
use std::sync::atomic::{AtomicBool, Ordering};
use termic_proto as proto;
use termic_proto::local::Stream;
use termic_proto::{exit_code, PanelEvent, PanelLine};

/// Run the session on an already-authenticated connection, until stdin
/// closes or Termic quits.
pub fn run(mut conn: Conn, token: &str, cmd: proto::Command) -> Result<Output, CliError> {
    conn.send_request(cmd, token)?;
    let first = next(conn.reader_mut())?.ok_or_else(|| lost("before the panel opened"))?;
    show(&first)?;
    conn.clear_read_timeout();
    let (mut reader, writer) = conn.into_split();
    static LEFT: AtomicBool = AtomicBool::new(false);
    // Not joined: a read of stdin has no way to be interrupted, and the
    // process ends with this function.
    std::thread::spawn(move || {
        if feed(std::io::stdin().lock(), &writer) {
            LEFT.store(true, Ordering::SeqCst);
            // Termic answers what it has read, then closes.
            let _ = writer.shutdown(Shutdown::Write);
        } else {
            // Half a line may be out, and nothing after it could be read. This
            // ends the loop below, so that the program can start again.
            let _ = writer.shutdown(Shutdown::Both);
        }
    });
    loop {
        match next(&mut reader) {
            Ok(Some(line)) => show(&line)?,
            _ if LEFT.load(Ordering::SeqCst) => return Ok(Output::ok(String::new())),
            Ok(None) => return Err(lost("Termic closed it")),
            Err(e) => return Err(e),
        }
    }
}

/// Send every panel on. False when the connection failed before the input ended.
fn feed(input: impl BufRead, mut writer: &Stream) -> bool {
    for line in input.lines() {
        let Ok(line) = line else { break };
        // Termic would end the connection over it.
        if let Some(message) = too_long(&line) {
            let event = PanelEvent::Error { message };
            let _ = say(&serde_json::to_string(&event).unwrap_or_default());
        } else if !line.trim().is_empty() && writeln!(writer, "{line}").is_err() {
            return false;
        }
    }
    true
}

fn next(reader: &mut impl BufRead) -> Result<Option<String>, CliError> {
    proto::read_line(reader).map_err(lost)
}

/// Pass an event on as it came, so that a program sees fields this version
/// does not know.
fn show(line: &str) -> Result<(), CliError> {
    match proto::parse_panel_line(line).map_err(lost)? {
        PanelLine::Done(reply) => {
            reply_to_result(*reply)?;
            Err(CliError::new(exit_code::ERROR, "unexpected reply to panel"))
        }
        // An error: the program that read this is gone.
        PanelLine::Event(_) => say(line).map_err(|e| CliError::new(exit_code::ERROR, e.to_string())),
    }
}

fn say(line: &str) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{line}")?;
    out.flush()
}

fn too_long(line: &str) -> Option<String> {
    let max = proto::MAX_LINE_BYTES as usize;
    (line.len() >= max).then(|| format!("the panel is {} bytes, and at most {max} fit", line.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_connection_that_takes_no_more_is_not_the_end_of_the_input() {
        let (ours, _theirs) = Stream::pair().unwrap();
        assert!(feed("{}\n\n{}\n".as_bytes(), &ours));
        // Termic stopped reading, with more to send than a socket holds.
        ours.set_write_timeout(Some(std::time::Duration::from_millis(50))).unwrap();
        let big = "x".repeat(proto::MAX_LINE_BYTES as usize - 1);
        assert!(!feed(format!("{big}\n{big}\n{big}\n").as_bytes(), &ours));
    }

    #[test]
    fn a_panel_too_long_to_send_is_answered_here() {
        let max = proto::MAX_LINE_BYTES as usize;
        assert!(too_long(&"x".repeat(max - 1)).is_none(), "with its line end it just fits");
        assert!(too_long(&"x".repeat(max)).unwrap().contains(&max.to_string()));
    }
}
