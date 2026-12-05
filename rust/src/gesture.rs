use crossbeam_channel::Sender;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::Read,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
const MODIFIERS: [u16; 8] = [29, 42, 54, 56, 97, 100, 125, 126];
#[derive(Default)]
pub struct DoubleTap {
    pressed: HashSet<(String, u16)>,
    candidate: Option<((String, u16), f64)>,
    last: Option<((String, u16), f64)>,
    cooldown: f64,
}
impl DoubleTap {
    pub fn feed(&mut self, device: &str, code: u16, value: i32, now: f64, mode: &str) -> bool {
        let key = (device.to_owned(), code);
        let keys = match mode {
            "double-ctrl" => [29, 97],
            "custom" => [0, 0],
            _ => [56, 100],
        };
        if value == 2 {
            return false;
        }
        if value == 1 {
            if self.pressed.contains(&key) {
                return false;
            }
            if self.pressed.is_empty() && keys.contains(&code) && now >= self.cooldown {
                self.candidate = Some((key.clone(), now));
            } else {
                self.candidate = None;
                self.last = None;
            }
            self.pressed.insert(key);
            return false;
        }
        if value != 0 {
            return false;
        }
        self.pressed.remove(&key);
        let Some((candidate, started)) = self.candidate.clone() else {
            return false;
        };
        if candidate != key {
            return false;
        }
        self.candidate = None;
        if !self.pressed.is_empty() || now - started > 0.35 {
            self.last = None;
            return false;
        }
        if self
            .last
            .as_ref()
            .is_some_and(|(prior, end)| *prior == key && (0.0..=0.4).contains(&(started - end)))
        {
            self.last = None;
            self.cooldown = now + 0.4;
            return true;
        }
        self.last = Some((key, now));
        false
    }
}
#[derive(Debug)]
pub enum KeyEvent {
    Toggle,
    State(usize, bool),
}
fn bits(file: &File, number: u64) -> std::io::Result<[u8; 96]> {
    let mut data = [0u8; 96];
    let result = unsafe {
        libc::ioctl(
            file.as_raw_fd(),
            0x80000000u64 | (96 << 16) | ((b'E' as u64) << 8) | number,
            data.as_mut_ptr(),
        )
    };
    if result < 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(data)
    }
}
fn bit(data: &[u8], key: usize) -> bool {
    data[key / 8] & (1 << (key % 8)) != 0
}
pub fn listen(
    mode: Arc<Mutex<String>>,
    stop: Arc<AtomicBool>,
    tx: Sender<KeyEvent>,
    testing: bool,
) {
    thread::spawn(move || {
        let mut devices: HashMap<String, File> = HashMap::new();
        let mut detector = DoubleTap::default();
        let mut next_scan = Instant::now();
        let mut prior = None;
        let mut last_mode = String::new();
        while !stop.load(Ordering::Relaxed) {
            let current_mode = mode.lock().unwrap().clone();
            if current_mode != last_mode {
                detector.candidate = None;
                detector.last = None;
                last_mode = current_mode;
            }
            if Instant::now() >= next_scan {
                next_scan = Instant::now() + Duration::from_secs(2);
                if let Ok(paths) = fs::read_dir("/dev/input") {
                    for path in paths.flatten() {
                        let name = path.file_name().to_string_lossy().into_owned();
                        if !name.starts_with("event") || devices.contains_key(&name) {
                            continue;
                        }
                        let sys = format!("/sys/class/input/{name}/device");
                        let virtual_device = fs::canonicalize(&sys)
                            .is_ok_and(|p| p.to_string_lossy().contains("/devices/virtual/"));
                        if testing && !virtual_device {
                            continue;
                        }
                        if virtual_device
                            && !(testing
                                && fs::read_to_string(format!("{sys}/name"))
                                    .is_ok_and(|s| s.trim() == "VoxTux shortcut test"))
                        {
                            continue;
                        }
                        if let Ok(file) = OpenOptions::new()
                            .read(true)
                            .custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC)
                            .open(path.path())
                            && let Ok(caps) = bits(&file, 0x21)
                            && bit(&caps, 30)
                            && (bit(&caps, 56) || bit(&caps, 100))
                        {
                            if let Ok(held) = bits(&file, 0x18) {
                                for code in 0..768 {
                                    if bit(&held, code) {
                                        detector.pressed.insert((name.clone(), code as u16));
                                    }
                                }
                            }
                            devices.insert(name, file);
                        }
                    }
                }
            }
            let mut removed = vec![];
            let mut resync = false;
            for (name, file) in &mut devices {
                let size = std::mem::size_of::<libc::input_event>();
                let mut buffer = vec![0u8; size * 64];
                match file.read(&mut buffer) {
                    Ok(0) => removed.push(name.clone()),
                    Ok(n) => {
                        for raw in buffer[..n].chunks_exact(size) {
                            let event = unsafe {
                                std::ptr::read_unaligned(raw.as_ptr().cast::<libc::input_event>())
                            };
                            if event.type_ == 0 && event.code == 3 {
                                resync = true;
                                break;
                            }
                            if event.type_ == 1
                                && detector.feed(
                                    name,
                                    event.code,
                                    event.value,
                                    event.time.tv_sec as f64 + event.time.tv_usec as f64 / 1e6,
                                    &last_mode,
                                )
                            {
                                let _ = tx.send(KeyEvent::Toggle);
                            }
                        }
                    }
                    Err(e) if e.kind() != std::io::ErrorKind::WouldBlock => {
                        removed.push(name.clone())
                    }
                    _ => {}
                }
            }
            for name in removed {
                devices.remove(&name);
                detector.pressed.retain(|(d, _)| d != &name);
                detector.candidate = None;
                detector.last = None;
            }
            if resync {
                detector = DoubleTap::default();
                for (name, file) in &devices {
                    if let Ok(held) = bits(file, 0x18) {
                        for code in 0..768 {
                            if bit(&held, code) {
                                detector.pressed.insert((name.clone(), code as u16));
                            }
                        }
                    }
                }
            }
            let state = (
                devices.len(),
                detector.pressed.iter().any(|(_, c)| MODIFIERS.contains(c)),
            );
            if prior != Some(state) {
                let _ = tx.send(KeyEvent::State(state.0, state.1));
                prior = Some(state);
            }
            thread::sleep(Duration::from_millis(10));
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    fn tap(d: &mut DoubleTap, key: u16, time: f64, mode: &str) -> bool {
        assert!(!d.feed("a", key, 1, time, mode));
        d.feed("a", key, 0, time + 0.05, mode)
    }
    #[test]
    fn bare_double_tap_and_cooldown() {
        let mut d = DoubleTap::default();
        assert!(!tap(&mut d, 56, 1.0, "double-alt"));
        assert!(tap(&mut d, 56, 1.2, "double-alt"));
        assert!(!tap(&mut d, 56, 1.3, "double-alt"));
        assert!(!tap(&mut d, 29, 2.0, "double-ctrl"));
        assert!(tap(&mut d, 29, 2.2, "double-ctrl"));
    }
    #[test]
    fn chords_long_holds_and_mixed_devices_do_not_trigger() {
        let mut d = DoubleTap::default();
        tap(&mut d, 56, 1.0, "double-alt");
        d.feed("a", 56, 1, 1.2, "double-alt");
        d.feed("a", 30, 1, 1.21, "double-alt");
        d.feed("a", 30, 0, 1.22, "double-alt");
        assert!(!d.feed("a", 56, 0, 1.25, "double-alt"));
        assert!(!tap(&mut d, 56, 1.4, "double-alt"));
        d.feed("b", 56, 1, 1.5, "double-alt");
        assert!(!d.feed("b", 56, 0, 1.6, "double-alt"));
    }
}
