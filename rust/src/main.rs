fn main() {
    // Set before GTK, inference, or any other worker threads are started.
    if std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland") {
        unsafe {
            std::env::set_var("GDK_BACKEND", "wayland");
        }
    }
    let result = if std::env::args().any(|arg| arg == "--engine") {
        // An engine must never outlive the desktop process that owns it.
        unsafe {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
        }
        voxtux::engine::worker()
    } else {
        desktop()
    };
    if let Err(error) = result {
        eprintln!("VoxTux: {error:#}");
        std::process::exit(1);
    }
}
#[cfg(feature = "desktop")]
fn desktop() -> anyhow::Result<()> {
    voxtux::desktop::run()
}
#[cfg(not(feature = "desktop"))]
fn desktop() -> anyhow::Result<()> {
    anyhow::bail!("Build with the desktop feature.")
}
