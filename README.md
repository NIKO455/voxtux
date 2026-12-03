<p align="center"><img src="assets/icon.svg" width="88" alt="VoxTux microphone"></p>

# VoxTux

**Speak naturally. Write anywhere. Keep your words on your computer.**

VoxTux is an open-source voice dictation app for Linux. Double tap Alt, speak, and finish: your words appear at the cursor in the app you were using. A compact recorder shows provisional text while you talk, and a local history keeps completed transcripts.

[![CI](https://github.com/NIKO455/voxtux/actions/workflows/ci.yml/badge.svg)](https://github.com/NIKO455/voxtux/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPLv3-blue.svg)](LICENSE)

**Status:** early desktop preview, tested on Pop!_OS 24.04 with COSMIC and Wayland. Other Linux desktops are welcome testing targets; automatic insertion and global shortcuts depend on compositor support. This is source you can build, not a packaged `.deb` or AppImage release yet.

**Known desktop limitation:** the latest native mouse-automation runs on COSMIC intermittently lose focus or fail to activate the recorder's Finish button. Keyboard stop and insertion passed in those runs. Until this is resolved, prefer the recording shortcut to finish, keep the destination field focused, and use manual paste if insertion does not complete. The full desktop suite is not currently claimed as consistently passing; see [testing status](docs/TESTING.md#current-standalone-verification).

VoxTux began as an independent Linux adaptation of [VoiceInk by Pax](https://github.com/Beingpax/VoiceInk). Its design and workflow are credited to that project. VoxTux is maintained by [Bhupendra Kathayat](https://github.com/NIKO455), welcomes contributions, and is not an official VoiceInk release. See [NOTICE.md](NOTICE.md) for provenance.

![VoxTux desktop](docs/images/dashboard.png)

![Compact recorder showing provisional words from a public speech fixture](docs/images/recorder.png)

## What it does

- Offline speech recognition with **Parakeet TDT 0.6B V3** or **Whisper Base**.
- A small recorder near the top of the screen, with live words, waveform, timer, Cancel, and Finish.
- Automatic text insertion without sending Enter, plus optional clipboard copying.
- Double Alt, double Ctrl, or editable COSMIC key combinations such as Super + Alt + D.
- Configurable recorder button order, background operation, and a tray menu.
- Local searchable history, copy/delete/export, and WAV file transcription.
- A native desktop UI with optional isolated Docker speech engines. No account or API key is required.

Internet access is needed to install dependencies and models. Once installed, speech recognition runs locally. Parakeet stays loaded for faster repeated dictation; it uses roughly 1 GB of RAM with a 2 GB container limit.

## Install from source

Use **Node.js 24 LTS**, npm, Git, Python 3, and a graphical Linux session with PipeWire. For Parakeet or containerized Whisper, also install [Docker Engine with Compose](https://docs.docker.com/engine/install/) or Docker Desktop. Your user must be able to run Docker without `sudo`; VoxTux itself should run as your normal user.

On Pop!_OS 24.04, install the desktop and local-build dependencies:

```sh
sudo apt update
sudo apt install git build-essential cmake python3 pipewire-bin pulseaudio-utils \
  wtype xwayland libgtk-3-0t64 libnss3 libasound2t64 libxss1 libgbm1
```

Install Node.js 24 using your preferred version manager or the [official Node.js downloads](https://nodejs.org/en/download). Package names differ on other distributions.

```sh
git clone https://github.com/NIKO455/voxtux.git
cd voxtux
npm ci
npm run setup
./voxtux
```

`setup` installs Electron if necessary, builds pinned whisper.cpp v1.8.3, and downloads the multilingual Whisper Base model (about 148 MB) with SHA-256 verification. This gives you a working **local Whisper** setup without Docker. Runtime downloads stay in ignored `.runtime/`; they are not part of the Git repository.

### Use Parakeet V3

Keep Docker running, then run:

```sh
npm run setup:parakeet
docker compose build parakeet
./voxtux
```

Choose **AI Models → Speech model → Parakeet V3**. A new profile prefers Parakeet if its image is already installed; an existing profile keeps its selection. Setup downloads about 671 MB of verified INT8 ONNX files. The runtime image is `voxtux-parakeet:0.2.0`.

Parakeet supports [25 languages](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), including English, with automatic language detection. **It does not support Nepali or Hindi.** Choose Whisper Base for those languages. Linux uses sherpa-onnx on CPU, while VoiceInk on Mac uses FluidAudio/Core ML; outputs and speed can differ. GPU acceleration is not configured.

### Optional Docker Whisper and app-menu entry

```sh
docker compose build engine
# Select Settings → Speech engine → Docker container when using Whisper.

npm run install:desktop
# Or explicitly enable background startup at login:
npm run install:desktop -- --autostart
```

The installer writes only VoxTux's desktop entry and, when requested, its autostart entry. It does not install system packages or change device permissions. Run it again if you move the checkout. Close an older VoiceInk Linux prototype before running VoxTux, so two apps do not respond to the same shortcut. Their history folders are separate; migration is currently manual.

### Whole app in Podman

The desktop UI, Parakeet V3, Whisper, and audio tools can run together in a rootless Podman container. Docker is not required, and the app does not start nested containers. After the source/model setup above:

```sh
./voxtux-container --build
./voxtux-container
npm run install:desktop -- --container --autostart
```

Use `./voxtux-container --quit` to stop it. The menu entry and autostart use the same container launcher; repeated launches reuse one running app. After changing app source, rebuild the image, quit, and start again. History persists in `~/.config/VoxTux` outside the container.

This mode targets Pop!_OS/COSMIC on Wayland with rootless Podman and the `crun` runtime. It shares desktop display/audio sockets, desktop D-Bus connections, readable keyboard devices, and the COSMIC shortcut configuration needed by these features. It does not mount your whole home or a Docker/Podman API socket. The container has no network at runtime. Desktop access means this is not an isolation boundary against a malicious GUI app. See [Podman's device and supplementary-group documentation](https://docs.podman.io/en/latest/markdown/podman-run.1.html) and [container details](docs/CONTAINER.md).

## Dictate

1. Place your cursor in the destination text field.
2. Double tap the same Alt key to start recording.
3. Speak. The recorder shows provisional words as they become available.
4. Double tap Alt again or click **✓** to finish and insert the final text.

Keep the destination field focused until insertion finishes. **×** cancels without saving. Clicking Finish never opens the dashboard. Closing the dashboard keeps the app in the background; **Settings → Quit VoxTux** or the tray's Quit command stops it and releases the model.

In **Settings**, change the recording shortcut, recorder button order, automatic insertion, clipboard copying, or language. Custom key combinations are currently integrated with COSMIC and reject existing desktop bindings. Bare Super remains the system launcher. On another desktop, bind this command in your system keyboard settings:

```sh
/absolute/path/to/voxtux/voxtux --toggle
```

Double taps use passive keyboard-device access through `/dev/input`. If your account lacks access, use a compositor shortcut instead. VoxTux never changes device permissions automatically. Membership in an input-device group grants broad keyboard access; see [the security notes](SECURITY.md) before changing it.

**File imports:** choose a 16 kHz, mono, 16-bit PCM WAV, up to 15 minutes. File transcripts go to History and are never inserted into another app. Microphone recordings also have a 15-minute limit.

## Privacy and data

- No telemetry, cloud speech API, account, or API key is implemented.
- Microphone audio is held in memory for capture and recognition. VoxTux does not intentionally save microphone recordings; the operating system may still swap memory or create crash dumps.
- Text, timestamps, and settings are stored in `~/.config/VoxTux/history.json` by default, with owner-only access. This file is **not encrypted**. An `XDG_CONFIG_HOME` override may change the location.
- Copying puts the transcript on the system clipboard; clipboard managers may keep their own copies. Disable copying in Settings if you do not want that.
- Keyboard handling emits shortcut and held-modifier state, not typed text, and does not log keystrokes.
- Docker speech containers have no network, home-folder mounts, exposed ports, or microphone devices. Audio travels over stdin; text returns over stdout.

See [architecture and data flow](docs/ARCHITECTURE.md) and [security reporting](SECURITY.md).

## Compatibility and limitations

The verified desktop is **Pop!_OS 24.04 / COSMIC / Wayland / x86-64**. The launcher uses XWayland for Electron windows on COSMIC to preserve the destination cursor. Text insertion still uses Wayland's virtual-keyboard protocol through `wtype`. GNOME, KDE, other compositors, X11 sessions, and ARM systems have not been validated for the full workflow. If insertion cannot run, the app saves and copies the result for manual pasting.

Live text is periodic recognition, not a native streaming recognizer. Parakeet checks for new speech every 800 ms and uses a recent eight-second window; the final result reprocesses the complete recording. Long recordings take longer to finish. A test machine produced first live words in about 1.1 seconds and completed insertion in about 1.6–3.1 seconds after finishing short fixtures. These are example measurements, not performance guarantees or Mac parity claims.

Not implemented yet: hold-to-talk, GPU acceleration, AI rewriting, vocabulary learning, cloud providers, automatic updates, audio playback/editing, and distribution packages. See the [roadmap](ROADMAP.md). Recognition accuracy depends on language, microphone, accent, and environment; the automated speech fixtures currently focus on English.

## Test and contribute

```sh
npm test
npm run test:integration

# Container tests, after downloading the corresponding models:
docker compose build tests parakeet-tests
docker compose run --rm tests
docker compose run --rm parakeet-tests

# A graphical desktop is required for these:
VOXTUX_MODEL=parakeet-v3 npm run test:ui
VOXTUX_MODEL=parakeet-v3 npm run test:desktop
```

The desktop suite controls a disposable keyboard and test text window, temporarily adds one COSMIC shortcut, and routes fixture audio through a private PipeWire sink. Run it only in a dedicated, unlocked test session. See [TESTING.md](docs/TESTING.md) for device requirements, cleanup, coverage, and limits. CI runs the unit and audio-format suites; hardware/desktop tests remain separate.

**Contributions are welcome:** bug fixes, accessibility, language testing, packaging, documentation, and support for more desktops. Start with [CONTRIBUTING.md](CONTRIBUTING.md), check the [issues](https://github.com/NIKO455/voxtux/issues), and follow our [Code of Conduct](CODE_OF_CONDUCT.md). Maintainers review changes before merging; opening a pull request is not a promise of acceptance.

## License and attribution

VoxTux code, original assets, and documentation are licensed under **GNU GPL version 3 only (`GPL-3.0-only`)**, unless a file states otherwise. You may use, study, modify, fork, and redistribute the project, including commercially, under that license. When distributing covered modifications, preserve notices, mark changes, provide the GPL license, and make the corresponding source available as required. You do not have to publish changes kept entirely private. No warranty is provided. The full [LICENSE](LICENSE) controls; this paragraph is a summary.

The original [VoiceInk](https://github.com/Beingpax/VoiceInk) design/workflow and its GPLv3 license are acknowledged in [NOTICE.md](NOTICE.md). Downloaded engines, models, and dependencies retain their own licenses, including MIT, Apache-2.0, and CC BY 4.0. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), especially before redistributing model files or binary bundles. Model weights are not included in this repository.
