# Testing VoxTux

Use public fixtures and disposable profiles. Never post real history, dictation, account details, or unrelated application screenshots in test reports.

## Rust checks

Rust 1.100.1 is used by the container and CI. Core tests do not need GTK, models, microphone access, or a desktop:

```sh
cargo fmt --manifest-path rust/Cargo.toml --check
cargo test --manifest-path rust/Cargo.toml --locked --no-default-features
```

For full desktop compilation, install GTK3, gtk-layer-shell, WebKitGTK 4.1, OpenSSL, and pkg-config development packages, or use the provided build image. Example from the repository root:

```sh
podman build -f Containerfile.rust-build -t localhost/voxtux-rust-build:0.2.0 .
podman run --rm --userns=keep-id --user "$(id -u):$(id -g)"   -v "$PWD:/app:rw" localhost/voxtux-rust-build:0.2.0   cargo clippy --locked --all-targets -- -D warnings
```

A writable Cargo cache mount can speed repeated development builds. Build targets stay under ignored `rust/target/`. Core coverage includes phrase/sample preservation, bounded chunks, WAV validation, shortcut gestures and conflicts, cancellation-related exit handling, literal insertion, clipboard daemon completion, atomic persistence, corrupt-history preservation, and migration of old settings.

## Actual desktop and engine tests

After preparing models and building `./voxtux-container --build`, run in an active, unlocked COSMIC/Wayland session:

```sh
./voxtux-container --test-ui
./voxtux-container --test-recording
./voxtux-container --test-long
./voxtux-container --test-pointer
```

`--test-audio` aliases the recording suite; `--test-desktop` aliases the pointer suite. All execute `scripts/test-rust-desktop.py` against the compiled Rust app, not the retained Electron backend.

The UI test loads the actual WebKit dashboard, checks the stylesheet and every navigation page, changes a preference through the page-to-Rust bridge, preserves a preexisting history entry, and verifies clean shutdown/persistence. It does not take desktop focus.

The long suite repeats the fixture four times with pauses, checks every word, and compares incremental Finish with full-file recognition using the same native model.

The recording suite sends public JFK speech through a private PipeWire sink and checks live words, exact normalized final words, duplicate Finish, immediate recorder dismissal, cancel/restart, a cancelled in-flight Parakeet import, silent-audio errors, real Whisper import, history deletion, and the rule that imported files are not pasted. It does not record the room microphone or play fixture audio through speakers.

**The pointer suite takes temporary keyboard/mouse focus.** Run it only while nobody is typing or moving the mouse. It requires writable `/dev/uinput` and creates disposable virtual devices. It opens a temporary native Wayland text field, injects double Alt, clicks the actual GTK ✓ and × controls, and checks exact insertion, preserved target focus, no dashboard opening, clipboard contents, double-Ctrl customization, and the hidden recorder after completion. A dashboard snapshot is written to ignored `test-results/rust-dashboard.png`. The clipboard is changed to public fixture text during this test.

Cleanup closes the app and test devices, deletes the temporary profile, and unloads only the private test sink. An abrupt kill can interrupt cleanup; inspect test-only resources before rerunning and never delete unrelated audio devices or containers. The production profile and documents are not test targets. The pointer suite also installs a temporary Super+Ctrl+Alt+D binding targeting only its test container, verifies the real COSMIC shortcut, and removes/restores that binding afterward. If nobody else changed the map, its original bytes and permissions are restored. Other shortcut conflict/preservation cases are covered in Rust tests.

## Current evidence and limits

On Pop!_OS 24.04 / COSMIC / Wayland / x86-64, the Rust release image passed the real WebKit, PipeWire/Parakeet, native pointer, clipboard, cancellation, and Whisper checks. One approximately 12-second English fixture yielded first provisional words after 0.816 seconds and insertion 1.323 seconds after Finish. A 48.3-second fixture with four repeated phrases and pauses finished incrementally in 0.654 seconds; recognizing the same complete file afterward took 2.763 seconds. Both preserved every expected word. The release test also verified a real custom COSMIC binding and a rendered WebKit screenshot. These include desktop polling/scheduling and are example timings, not guarantees. An earlier Electron/native-panel test on this system took about 1.41 seconds for click-to-insertion, but separate runs do not establish a controlled speedup percentage.

The model remains native CPU inference. Incremental phrase work can reduce the final backlog, especially for longer speech with pauses; a Rust rewrite alone does not establish faster model execution. Phrase boundaries can affect recognition accuracy. Longer, multilingual, noisy, real-microphone, multi-application, scaling, docking, suspend/resume, and other compositor workloads need broader testing. The Mac VoiceInk binary cannot be run on this Linux machine, so there is no side-by-side Mac benchmark or claim of complete parity.

## Legacy compatibility checks

The retained JavaScript/Python implementation has independent tests:

```sh
npm ci --ignore-scripts
npm test
python3 -B tests/test_parakeet.py  # needs NumPy 2.2.6
```

CI runs these alongside Rust core tests, formatting, and full desktop Clippy checks. Hardware and graphical tests are separate because hosted CI has no COSMIC session or input devices. Old Electron/Playwright and Python GTK tests do not verify the Rust runtime; see [LEGACY.md](LEGACY.md).
