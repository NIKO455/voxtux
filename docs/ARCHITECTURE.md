# Architecture

The default app is Rust, with a native GTK3/layer-shell recorder and the existing HTML/CSS dashboard embedded in WebKitGTK. Speech runs locally in the same rootless Podman container. There is no application server or cloud account.

## Components

- `rust/src/desktop/` owns GTK windows, tray, WebKit's restricted resource scheme and message bridge, native dialogs, settings, and text delivery. The recorder has keyboard interactivity disabled, so its buttons do not take the destination cursor.
- `rust/src/recording.rs` coordinates capture, phrase commits, previews, stopping, cancellation, and completed transcripts on the GTK main loop. Blocking I/O and inference run in separate threads/processes.
- `rust/src/audio.rs` validates PCM WAV files and splits speech near quiet boundaries without dropping or duplicating samples.
- `rust/src/engine.rs` owns a resident Rust `--engine` child using sherpa-onnx 2.0.3 and INT8 Parakeet V3. It exchanges framed WAV bytes and JSON results over pipes. Whisper invokes the pinned `whisper-cli` executable over stdin.
- `rust/src/gesture.rs` reads permitted evdev keyboards passively. It recognizes bare double taps, suppresses chords/repeats, and reports held modifiers without collecting typed text.
- `rust/src/shortcuts.rs` validates custom combinations and edits only this app's COSMIC binding, checking existing default and custom shortcuts first.
- `rust/src/store.rs` atomically persists version-1 history and preferences with owner-only permissions. Existing entries and unknown preferences are retained; malformed history is never silently overwritten.
- `rust/src/process.rs` bounds child-process work and filters control characters before insertion. Clipboard commands wait for the short-lived parent, not the daemon that retains ownership of copied text.
- `scripts/container.py` is the host launcher, using Python's standard library. The final image contains no Electron, Node runtime, or Python speech package. Python inside it supports integration tests.

## Recording and recognition

The lifecycle is idle → starting → recording → stopping → transcribing → idle, with a visible error state when needed. Finish is idempotent. Cancel invalidates the current epoch and signals active inference so late results cannot be saved or pasted.

`pw-record` supplies mono signed 16-bit PCM at 16 kHz. Capture reads continuously on its own thread and drains buffered bytes when stopping. An expected PipeWire interrupt exit is distinct from a microphone failure. Recording is bounded at 15 minutes.

For Parakeet, pauses of at least 500 ms after speech close a phrase, retaining 200 ms of trailing context. Continuous speech is split near a quiet point between 12 and 20 seconds. Completed phrases are decoded and cached while capture continues. Preview work uses the current tail and is never promoted into final history. Finish decodes only the remaining tail and joins it with committed phrases. Queued phrase work can still take time to finish; the app does not promise a fixed latency. The model is an offline recognizer, so chunk boundaries can affect wording and punctuation.

A single inference queue prevents concurrent model calls. Work carries an epoch and cancellation token. On cancellation the native worker is killed and can be recreated for the next request. Warm-up loads Parakeet once when selected; selecting Whisper or quitting releases it. The worker receives a parent-death signal so it cannot remain after the app exits.

Whisper retains periodic previews and full final recognition. It is a fallback, not the incremental Parakeet path. File imports are decoded and saved, never inserted automatically.

## Delivery and focus

Successful recognition saves one history entry, changes the recorder to idle, and hides it immediately. Clipboard and insertion run separately, so a clipboard owner cannot hold the visible recorder open. Delivery waits for modifiers to release, requires an active/unlocked session, and refuses to type while an app-owned window is focused. Text goes to `wtype` through stdin with control characters replaced by spaces; no shell interpolation or intentional Enter key is used. If insertion is unavailable, copying provides a manual-paste fallback.

The user must keep the intended field focused. Wayland does not expose a universal cross-application cursor target; support is verified on COSMIC, not every compositor.

## UI and control boundary

The dashboard loads only embedded allowlisted assets at `voxtux://app/index.html`, with a restrictive CSP, denied web permissions, and blocked external navigation. Both JavaScript and Rust enforce the bridge action allowlist. Native file dialogs provide selected paths; page JavaScript cannot request arbitrary filesystem reads or internal actions.

A private Unix socket allows subsequent launches to toggle recording, show the dashboard, or quit. Production socket clients cannot read history or execute test actions. Development RPC, snapshots, and temporary input targets require `VOXTUX_TEST=1` and a disposable profile. See SECURITY.md for container and WebKit sandbox limits.

## Compatibility

The persisted schema remains version 1. The new runtime always uses its bundled engines; old backend preferences do not invoke Docker. The normal launcher delegates to Podman unless a native binary is installed beside it. The Electron/Python implementation remains in `src/` as a documented legacy path. Full workflow verification currently covers Pop!_OS 24.04 / COSMIC / Wayland / x86-64.
