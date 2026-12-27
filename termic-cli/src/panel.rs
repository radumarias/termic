//! `termic panel`: stdin and stdout wired to a task's panel. Whole panels go
//! in, a line each, and what the person presses comes out.

use crate::client::{lost, reply_to_result, Conn};
use crate::{CliError, Output};
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use termic_proto as proto;
use termic_proto::{exit_code, PanelLine};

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
        let mut writer = writer;
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if !line.trim().is_empty() && writeln!(writer, "{line}").is_err() {
                return;
            }
        }
        LEFT.store(true, Ordering::SeqCst);
        // Termic answers what it has read, then closes.
        let _ = writer.shutdown(std::net::Shutdown::Write);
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
        PanelLine::Event(_) => {
            let mut out = std::io::stdout().lock();
            // The program that read this is gone.
            writeln!(out, "{line}").and_then(|()| out.flush()).map_err(|e| CliError::new(exit_code::ERROR, e.to_string()))
        }
    }
}
