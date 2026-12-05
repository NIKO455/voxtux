<p align="center"><img src="assets/icon.svg" width="88" alt="VoxTux microphone"></p>

# VoxTux

**Speak naturally. Write anywhere. Keep your words on your computer.**

VoxTux is an open-source dictation app for Linux. Double tap Alt, speak, and finish: your words appear at the cursor in the app you were using. A compact recorder shows provisional text while you talk, and a local history keeps completed transcripts.

[![CI](https://github.com/NIKO455/voxtux/actions/workflows/ci.yml/badge.svg)](https://github.com/NIKO455/voxtux/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPLv3-blue.svg)](LICENSE)

**Version 0.2 uses Rust** for recording, shortcuts, recognition coordination, history, and text delivery. The recorder is native GTK/Wayland; the existing dashboard design runs in WebKitGTK. The complete app and both speech engines run in one rootless Podman container. No Electron, Node.js, Python speech worker, Docker daemon, or nested container is required at runtime.

**Status:** source preview, tested on Pop!_OS 24.04 with COSMIC, Wayland, and x86-64. Other desktops and architectures are not verified. There is no packaged `.deb` or AppImage release yet.

VoxTux began as an independent Linux adaptation of [VoiceInk by Pax](https://github.com/Beingpax/VoiceInk). Its design and workflow are credited to that project. VoxTux is maintained by [Bhupendra Kathayat](https://github.com/NIKO455), welcomes contributions, and is not an official VoiceInk release. See [NOTICE.md](NOTICE.md).

![VoxTux desktop](docs/images/dashboard.png)

![Compact recorder showing provisional words from a public speech fixture](docs/images/recorder.png)

## Features

- Offline **Parakeet TDT 0.6B V3** and **Whisper Base** recognition.
- A compact top recorder with live words, waveform, timer, Cancel, and Finish.
- Automatic insertion without sending Enter, optional clipboard copying, and no dashboard activation when finishing.
- Double Alt, double Ctrl, or editable COSMIC combinations such as Super + Alt + D.
- Configurable recorder button order, background operation, and a tray menu.
- Searchable local history, copy/delete/export, and WAV imports.
- Incremental Parakeet recognition: completed phrases are decoded while you speak; Finish decodes the unfinished tail instead of the whole recording again.

No account, API key, telemetry, or cloud speech service is implemented. Internet access is needed to prepare dependencies and models; the running container has no network.

## Install from source

Use a graphical PipeWire/Wayland session, Git, Python 3, **Node.js 24 LTS** for model preparation, and rootless **Podman with crun**. Run the app as your normal desktop user, without sudo. On Pop!_OS 24.04:

```sh
sudo apt update
sudo apt install git python3 podman crun
```

Install Node.js 24 using your preferred version manager or the [official downloads](https://nodejs.org/en/download). Then:

```sh
git clone https://github.com/NIKO455/voxtux.git
cd voxtux
node scripts/setup.mjs --container
node scripts/setup-parakeet.mjs
./voxtux-container --build
./voxtux
```

The setup scripts use Node's standard library; `npm ci` is unnecessary for the Rust app. They verify pinned whisper.cpp source and model checksums, downloading approximately 148 MB for Whisper and 671 MB for Parakeet. The container builds Rust and whisper.cpp and installs GTK/WebKit internally; host Rust or GTK development packages are unnecessary. The first build takes several minutes and needs several GB of disk space. Downloaded models and builds stay ignored by Git.

Add an app-menu entry and optionally enable background startup at login:

```sh
node scripts/install-desktop.cjs --container --autostart
```

Omit `--autostart` for just the menu entry. The installer does not change device permissions or install system packages. Reinstall the entry if you move the checkout.

### Update an existing installation

```sh
git pull --ff-only
./voxtux-container --build
./voxtux-container --quit
./voxtux-container --background
```

The existing `~/.config/VoxTux/history.json` format is preserved, including saved transcripts and preferences. The old running container continues until you quit it; rebuilding alone does not replace it. Back up your profile before upgrading. `./voxtux-container --quit` also stops the background app. Repeated launches reuse one instance.

The Electron implementation remains in the repository for reference and regression tests; see [legacy setup](docs/LEGACY.md). The normal launcher now selects Rust.

## Dictate

1. Place your cursor in the destination text field.
2. Double tap the same Alt key to start recording.
3. Speak. Provisional words appear in the recorder.
4. Double tap Alt again or click **✓** to finish and insert the final text.

Keep the destination focused until insertion finishes. **×** cancels without saving. Finish does not open the dashboard. The recorder hides when transcription completes, while clipboard/insertion work finishes separately. Closing the dashboard leaves the app in the background; Settings or the tray can quit it.

Settings controls the shortcut, recorder button order, automatic insertion, clipboard copying, and language. Custom combinations check for conflicts with COSMIC bindings. Bare Super remains the system launcher. If double taps are unavailable, configure a compositor shortcut to:

```sh
/absolute/path/to/voxtux/voxtux-container --toggle
```

Double taps require passive read access to keyboard devices under `/dev/input`. VoxTux never grants this permission automatically. Input-device access is broad; see [SECURITY.md](SECURITY.md). Restart the container after connecting a new keyboard.

**Files:** put a 16 kHz, mono, 16-bit PCM WAV in `~/.config/VoxTux/Files`, then import it from the dashboard. Imports are saved to history and never automatically inserted. Exports default to that persistent folder. Recordings and imports have a 15-minute limit.

## Models and performance

Parakeet uses the same V3 model family as VoiceInk's Mac implementation, with the sherpa-onnx INT8 conversion on CPU. Mac VoiceInk uses FluidAudio/Core ML; the inference implementation, quantization, outputs, and speed can differ. GPU acceleration is not configured.

Parakeet supports [25 languages](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), with automatic detection. **Nepali and Hindi are not supported by this model**; select Whisper Base for them. The test suite currently focuses on English, and language accuracy depends on the microphone, accent, and environment.

Parakeet stays loaded between utterances. Rust coordinates completed phrases and previews without blocking the UI. Live text uses periodic offline recognition, not a native streaming model: words can change before a phrase is committed. Quiet pauses identify phrase boundaries; long continuous speech is split near a quiet point with at most 20 seconds per segment. This can produce different punctuation or wording from decoding the entire recording at once.

A release-image test on Pop!_OS produced first live words in **0.82 seconds** and inserted a roughly 12-second English fixture **1.32 seconds after Finish**, including clipboard copying. In a 48-second fixture with pauses, incremental Finish saved the result in **0.65 seconds**, compared with **2.76 seconds** for full-file recognition using the same model. These are specific workloads, not universal speed claims or a Mac comparison. Rust does not make the underlying neural model arbitrarily faster. See [test coverage and limits](docs/TESTING.md).

## Privacy and container access

- Microphone audio stays in memory; VoxTux does not intentionally save it. Operating-system swap and crash dumps are outside the app's control.
- History and settings are plaintext in `~/.config/VoxTux/history.json`, written atomically with owner-only permissions. Backups and other processes running as your user may read them.
- Clipboard managers may retain copied transcripts. Copying can be disabled in Settings.
- Keyboard handling detects shortcut gestures and held modifiers without logging typed text.
- The container shares display/audio and desktop D-Bus sockets, readable keyboard devices, the VoxTux profile, and the COSMIC shortcut folder. It does not mount your whole home or a Docker/Podman control socket.

Desktop integration is not a security boundary against a malicious GUI app. Runtime uses rootless Podman, a read-only image, no network, and dropped capabilities. See [container details](docs/CONTAINER.md), [architecture](docs/ARCHITECTURE.md), and [security reporting](SECURITY.md).

## Test and contribute

```sh
# Rust core tests, with Rust 1.100.1 installed:
cargo test --manifest-path rust/Cargo.toml --locked --no-default-features

# After building the image, in a graphical session:
./voxtux-container --test-ui
./voxtux-container --test-recording

# Takes temporary keyboard/mouse focus; leave the desktop idle:
./voxtux-container --test-pointer
```

Tests use a disposable profile and public speech through a private audio sink. The pointer suite also needs writable `/dev/uinput`. See [TESTING.md](docs/TESTING.md) for details and the retained JavaScript/Python checks. Desktop tests are separate from CI.

Contributions are welcome: bug fixes, accessibility, language evaluation, packaging, documentation, and support for other desktops. Read [CONTRIBUTING.md](CONTRIBUTING.md), the [roadmap](ROADMAP.md), and our [Code of Conduct](CODE_OF_CONDUCT.md). Maintainers review changes before merging.

## License and attribution

VoxTux code, original assets, and documentation are licensed under **GNU GPL version 3 only (`GPL-3.0-only`)**, unless a file states otherwise. You may use, study, modify, fork, and redistribute the project, including commercially, under that license. When distributing covered modifications, preserve notices, mark changes, provide the GPL license, and make the corresponding source available as required. You do not have to publish changes kept entirely private. No warranty is provided. The full [LICENSE](LICENSE) controls; this paragraph is a summary.

The original [VoiceInk](https://github.com/Beingpax/VoiceInk) design/workflow and its GPLv3 license are acknowledged in [NOTICE.md](NOTICE.md). Downloaded engines, models, and dependencies retain their own licenses, including MIT, Apache-2.0, and CC BY 4.0. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), especially before redistributing model files or binary bundles. Model weights are not included in this repository.
