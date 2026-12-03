# Testing VoxTux

## Fast checks and CI

```sh
npm ci
npm test
```

These tests use temporary stores and fake process streams for recording state, WAV validation, single delivery, cancellation, worker reuse/recovery/timeouts, shortcut conflicts, and desktop-entry installation. Python's gesture tests use synthetic events, not your keyboard. They require Node.js 24 and Python 3, with no Docker, model, or graphical session.

CI also installs pinned NumPy 2.2.6 and runs `python3 -B tests/test_parakeet.py`. That checks audio-format validation, quiet-input normalization, and segment sample preservation. Without `PARAKEET_REAL_TEST=1`, real-model recognition tests are explicitly skipped. CI is not proof of desktop or recognition accuracy.

## Model and Docker tests

After `npm run setup`:

```sh
npm run test:integration
docker compose build engine tests
docker compose run --rm tests
VOXTUX_BACKEND=docker npm run test:integration
```

The integration test recognizes whisper.cpp's public JFK sample and checks expected phrases and persistence. The Docker test image also runs the shared unit and shortcut tests without host keyboard/audio access.

After `npm run setup:parakeet` as well:

```sh
docker compose build parakeet parakeet-tests
docker compose run --rm parakeet-tests
VOXTUX_MODEL=parakeet-v3 npm run test:integration
```

The Parakeet suite checks real normal/quiet speech, silence, and a 48-second fixture with repeated passages. It checks that long-input segmentation does not lose or duplicate samples or expected phrases. The real model is loaded once for the Python recognition suite. Run model-heavy suites serially on memory-limited Docker Desktop VMs.

## UI and capture

```sh
npm run test:ui
npm run test:audio
VOXTUX_MODEL=parakeet-v3 npm run test:ui
```

These need a graphical desktop, Electron's native libraries, PipeWire tools, model files, and the applicable engine image. UI tests use a temporary profile and check navigation, imports, history, copy/export, deletion confirmation, preference persistence, escaped text, the recorder, and settings. Capture tests use a temporary private PipeWire sink; they do not record the room microphone or play speech through speakers.

Playwright may use test-only Chromium launch flags. The normal `./voxtux` launcher retains Electron's sandbox and must also work on the target distribution. Fix a distribution's supported sandbox/AppArmor setup instead of adding `--no-sandbox` to the normal launcher.

## Real shortcuts, mouse clicks, and insertion

```sh
VOXTUX_MODEL=parakeet-v3 npm run test:desktop
```

Use a **dedicated, unlocked COSMIC test session** with `xdotool`, writable `/dev/uinput`, readable test keyboard events, and a running Docker engine. The script deliberately changes desktop focus and moves the pointer; do not type into other apps while it runs. It creates a separate test text window, a disposable keyboard, a temporary profile, a private audio sink, and one temporary COSMIC shortcut.

It tests single-key/chord rejection, double Alt/Ctrl, Super + Alt + D, preview-before-stop, complete final transcription, insertion at an existing cursor, literal Unicode, Cancel/Finish, late/double Finish clicks, no dashboard activation, button order, and physical clicks on every connected monitor. Synthetic audio comes from the public fixture; private user documents and real history are not test targets.

The test restores/removes its own shortcut and temporary resources in `finally`. Abrupt process termination can interrupt cleanup; check for a test-only VoxTux binding, a `voxtux_desktop_…` audio sink, or a test process before rerunning. Do not delete unrelated shortcuts, containers, or audio devices. With no existing COSMIC custom map, the test creates a temporary one and removes it when it is still unchanged by other software.

Screenshots and measured timings are saved in ignored `test-results/`. Only deliberately reviewed screenshots from temporary profiles should be copied into `docs/images/` for publication. Timing includes live-preview latency, shortcut-to-insertion, and click-to-insertion; do not compare different utterance lengths as equivalent workloads.

## Limits of current evidence

The original Linux implementation passed real Parakeet dictation, keyboard, mouse, focus, and insertion checks on a Pop!_OS 24.04 COSMIC session with two monitors. The standalone VoxTux checkout is tested again before publication. These fixtures do not establish reliability for every application, microphone, accent, supported language, compositor, or hardware configuration. macOS VoiceInk cannot be executed on this test machine; comparisons with it are source/workflow references, not a side-by-side binary benchmark.

## Current standalone verification

Before initial publication, a fresh checkout setup built the pinned local engine and verified its model. Unit/gesture/installer checks, local Whisper recognition, the normal sandboxed launcher, and the Parakeet UI suite passed. Actual desktop runs also verified double Alt, live previews, full Parakeet recognition, Unicode insertion, and file-import exclusion.

The complete native desktop suite is **not consistently passing** on the current COSMIC test session. Some runs lose destination focus when the recorder appears; others preserve focus and successfully insert via the keyboard, but an injected native mouse click does not trigger Finish even when XWayland reports the pointer over the recorder. The exact compositor/input cause remains unresolved. Renderer-level button tests pass, which does not establish native pointer reliability. The tests retain their assertions and diagnostics rather than silently skipping these failures.

Prefer the recording shortcut for finishing in this preview. Check the destination app and compositor before relying on automatic insertion. Improved COSMIC focus/pointer handling and reproducible desktop automation are tracked as early priorities in the roadmap.

## Whole-app Podman verification

After building the desktop image, the launcher exposes isolated tests:

```sh
./voxtux-container --test-recording
./voxtux-container --test-audio
./voxtux-container --test-desktop
./voxtux-container --test-pointer
```

The recording and desktop tests need writable `/dev/uinput` for a disposable test keyboard. The recording test checks actual keyboard events through the listener and active-session check, PipeWire capture from a private sink, live preview, final Parakeet recognition, Cancel, a renderer-level Finish click without dashboard activation, double-Ctrl customization, and bundled Whisper. It does not type into a real user document. The desktop test separately checks native destination focus, physical pointer actions, and automatic insertion; its assertions are retained.

On Pop!_OS/COSMIC with rootless Podman 4.9.3, the container recording test passed. One fixture produced live text after 2.36 seconds and a final saved result 1.18 seconds after stopping. Keyboard-device access, the configured system microphone, and the active/unlocked session were also detected inside the container. The older Electron/XWayland insertion test failed to activate its temporary target window; it is retained to track that backend.

The Podman app now uses the native GTK layer-shell recorder. `--test-pointer` uses real uinput pointer events and a temporary native Wayland text field. It verifies ✓ ends capture and inserts the exact final transcript while preserving keyboard focus, and × cancels/hides without another history entry or insertion. This passed on the tested COSMIC session, with about 1.41 seconds from native ✓ click to insertion. It does not establish reliability in every application or compositor. This test briefly takes over a monitor and pointer; run it only while nobody is typing or moving the mouse. All audio is a public fixture routed through a private sink, and its profile is disposable.

The recorder now hides as soon as transcription completes. The old three-second success-message timer made it look stuck after insertion, and subsequent status updates restarted the delay. The pointer test also checks that the recorder is already hidden when insertion finishes.

With the app running, test the actual GTK overlay's lifecycle without moving the pointer, taking keyboard focus, or recording audio:

```sh
podman exec voxtux-desktop python3 -B /app/tests/test_native_panel.py
```

All four lifecycle checks passed on COSMIC: completion dismisses within 250 ms, late idle updates leave it hidden, recording can restart, and errors remain visible until dismissed. Cancellation also hides immediately. These graphical tests run separately from the unit suite because they need a Wayland compositor and GTK layer-shell.
