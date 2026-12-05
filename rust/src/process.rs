use anyhow::{Result, bail};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
pub fn run(
    command: &str,
    args: &[&str],
    input: Vec<u8>,
    timeout: Duration,
    cancel: Option<Arc<AtomicBool>>,
) -> Result<Vec<u8>> {
    let mut child = Command::new(command)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let writer = thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let out = thread::spawn(move || {
        let mut b = vec![];
        let _ = stdout.take(2_000_000).read_to_end(&mut b);
        b
    });
    let err = thread::spawn(move || {
        let mut b = vec![];
        let _ = stderr.take(32_000).read_to_end(&mut b);
        b
    });
    let deadline = Instant::now() + timeout;
    let mut expired = false;
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if Instant::now() > deadline || cancel.as_ref().is_some_and(|v| v.load(Ordering::Relaxed)) {
            expired = true;
            let _ = child.kill();
            break child.wait()?;
        }
        thread::sleep(Duration::from_millis(10));
    };
    let _ = writer.join();
    let output = out.join().unwrap_or_default();
    let errors = err.join().unwrap_or_default();
    if expired {
        bail!("Operation cancelled or timed out.");
    }
    if !status.success() {
        bail!("{command} failed: {}", String::from_utf8_lossy(&errors));
    }
    Ok(output)
}
pub fn session_active() -> bool {
    run(
        "loginctl",
        &[
            "show-session",
            &std::env::var("XDG_SESSION_ID").unwrap_or_else(|_| "auto".into()),
            "-p",
            "LockedHint",
            "-p",
            "Active",
        ],
        vec![],
        Duration::from_millis(1500),
        None,
    )
    .is_ok_and(|b| {
        let s = String::from_utf8_lossy(&b);
        s.contains("LockedHint=no") && s.contains("Active=yes")
    })
}

/// Helpers such as wl-copy fork a clipboard owner. Capturing their output pipes
/// and waiting for EOF would wait until clipboard ownership ends, not until the
/// requested copy completes. Null output lets their short-lived parent report it.
pub fn send(command: &str, args: &[&str], input: Vec<u8>, timeout: Duration) -> Result<()> {
    let mut child = Command::new(command)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let writer = thread::spawn(move || stdin.write_all(&input));
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("{command} timed out");
        }
        thread::sleep(Duration::from_millis(10));
    };
    writer
        .join()
        .map_err(|_| anyhow::anyhow!("Input writer stopped"))??;
    if !status.success() {
        bail!("{command} failed ({status})");
    }
    Ok(())
}
pub fn safe_text(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_control() || c == '\u{2028}' || c == '\u{2029}' {
                ' '
            } else {
                c
            }
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn insertion_cannot_submit_or_inject_commands() {
        assert_eq!(
            safe_text("नमस्ते\n$(whoami)\t\u{2028}test"),
            "नमस्ते $(whoami)  test"
        );
    }
    #[test]
    fn subprocess_deadline_and_stdin() {
        assert_eq!(
            run("cat", &[], b"hello".to_vec(), Duration::from_secs(1), None).unwrap(),
            b"hello"
        );
        assert!(run("sleep", &["5"], vec![], Duration::from_millis(30), None).is_err());
    }
    #[test]
    fn daemonized_clipboard_owner_does_not_delay_completion() {
        let started = Instant::now();
        send(
            "sh",
            &["-c", "cat >/dev/null; sleep 2 &"],
            b"clipboard text".to_vec(),
            Duration::from_secs(1),
        )
        .unwrap();
        assert!(started.elapsed() < Duration::from_secs(1));
    }
}
