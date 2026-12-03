# Architecture

VoxTux keeps the desktop integration on the host and can isolate speech recognition in Docker. There is no application server or cloud account.

## Components

- `src/main.cjs` owns Electron windows, the tray, trusted IPC handlers, model readiness, settings, session checks, and transcript delivery.
- `src/preload.cjs` exposes only the permitted actions and status events to renderers. `src/ui/` contains the dashboard and compact recorder. Audio capture does not use browser microphone permissions.
- In the Podman Wayland app, `src/native-panel.cjs` supervises `src/native-panel.py`, a GTK layer-shell recorder. Status arrives over stdin; only Finish/Cancel actions return over stdout. Keyboard interactivity is disabled, so clicking the overlay preserves the destination's keyboard focus. The Electron recorder remains the fallback for the native desktop build and renderer tests.
- `src/core.cjs` owns recording/transcription state, WAV validation, live previews, history persistence, cancellation, and speech-backend selection.
- `src/parakeet-worker.cjs` owns a single resident Docker worker. It serializes requests, prioritizes final work, rejects cancelled/stale responses, handles timeouts, and removes its own container on shutdown.
- `src/parakeet.py` loads sherpa-onnx once in worker mode. It accepts length-framed WAV requests and returns JSON-line responses. Its reader can receive cancellation while a decoding thread runs; cancellation is checked between bounded segments.
- `src/desktop.cjs` observes shortcut readiness and held modifiers, and sends final text to `wtype` over stdin. It falls back to clipboard copying when automatic insertion is unavailable.
- `src/alt-shortcut.py` uses standard-library evdev access for bare double-tap gestures. It never grabs or re-emits keyboard input, and sends no typed text to the UI.
- `src/shortcuts.cjs` validates custom combinations and edits only VoxTux's binding in the COSMIC custom shortcut map. It checks existing default/custom bindings before changing anything.

## Recording lifecycle

The state moves through idle → starting → recording → stopping → transcribing → idle, or into an actionable error state. Cancel discards the current work and returns to idle. Repeated Finish requests are idempotent; they do not open a window or start another recording.

`pw-record` supplies 16 kHz, mono, signed 16-bit PCM. The app accumulates at most 15 minutes of audio, updates the meter, and checks for speech before requesting a preview. Parakeet checks every 800 ms after at least 0.8 seconds of audio, using up to the recent eight seconds. Whisper previews check every three seconds using up to 20 seconds. Only one preview can be active at a time.

Preview words are provisional. They are shown in the recorder but never saved to history or inserted. Finish stops capture, cancels outstanding preview work, and transcribes the full recording. Long Parakeet input is split near quiet boundaries into segments of at most 20 seconds, preserving every sample. This limits encoder memory; it is not a streaming ASR API.

After successful final recognition, the app saves one history entry and emits one transcript event. Microphone results can be inserted; file imports cannot. Delivery waits for held modifiers to release, checks that the session is active/unlocked and VoxTux is not focused, and filters control characters so it does not intentionally press Enter. Users must keep the intended field focused until delivery completes.

## Model lifecycle

Parakeet V3 uses `voxtux-parakeet:0.2.0`. The worker loads the model at startup or selection and keeps it between utterances. It has a read-only filesystem, no network, no host mounts, no capabilities, UID 65534, a 2 GB memory limit, four CPUs, and a process limit. Startup, inference, and cancellation deadlines bound failure handling. A failed worker can be restarted by the next recording. Quit or switching to Whisper releases it.

Whisper Base uses the local `whisper-cli` process or `voxtux-engine:0.1.0`, with a new process per recognition. Container Whisper has a 1 GB memory limit and the same network/mount restrictions. Docker Desktop adds VM memory overhead beyond the model process.

Model downloads and dependency versions are pinned in setup scripts, the npm lockfile, and Python requirements. Setup verifies SHA-256 for model files and the source revision for whisper.cpp. Models are not published in the Git repository.

## Persistence and compatibility

`Store` writes `history.json` atomically in Electron's user-data directory, normally `~/.config/VoxTux/`, using a private directory and owner-only file mode. It stores text, metadata, and settings, not microphone audio. The file is plaintext. Existing valid settings merge with new defaults; malformed history is preserved and produces an error rather than being silently overwritten.

On COSMIC, the launcher chooses XWayland for Electron windows because native Wayland activation can steal the destination cursor. The recorder is non-focusing and has a minimum top clearance where XWayland does not report the desktop panel's work area. The selected display is retained during capture. Actual insertion remains a Wayland operation through `wtype`.

Only Pop!_OS/COSMIC has been verified end to end. Adding another desktop means testing activation, shortcuts, text insertion, device/session permissions, and cancellation together, not simply removing the compatibility check.
