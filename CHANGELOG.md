# Changelog

## 0.2.0 — Rust desktop preview

- Replaced the default Electron/Python runtime with Rust, a native GTK/Wayland recorder, and the existing dashboard in WebKitGTK; the legacy implementation remains opt-in.
- Moved capture, shortcuts, history, cancellation, and text delivery into Rust. Parakeet remains a resident native worker with the same V3 INT8 model; completed phrases are recognized during capture and reused on Finish.
- Fixed clipboard daemon waits and expected PipeWire stop exits. The recorder hides when transcription completes; Finish preserves the destination focus without opening the dashboard.
- Preserved version-1 history/preferences and added real WebKit, PipeWire, native-pointer, clipboard, cancellation, silent-audio, and Whisper integration checks.
- Made rootless Podman the default launcher, with no runtime Electron/Node, Python speech packages, Docker daemon, or nested containers. Added Rust build/CI checks and updated contributor/setup documentation.


## 0.1.0 — Initial public preview

- Extracted the Linux implementation into the independently named VoxTux project, with VoiceInk attribution and GPL-3.0-only licensing.
- Added self-contained assets, source installation, an optional desktop/autostart installer, contributor documentation, and CI.
- Included local Whisper Base and Docker Parakeet V3, a reusable model worker, provisional live words, and automatic insertion.
- Included double Alt/Ctrl and custom COSMIC shortcuts, configurable recorder button order, and a Finish control that does not open the dashboard.
- Included history, copy/search/delete/export, WAV imports, worker/cancellation tests, and real desktop test scripts.

This is a source preview. Binary packages, automatic updates, and broad compositor/language validation are not included.

Known limitation: the native COSMIC desktop suite intermittently fails on focus or physical Finish clicks. Keyboard finish/insertion and renderer button tests pass; full desktop reliability is not claimed for this preview.
