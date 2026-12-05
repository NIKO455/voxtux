# Legacy Electron implementation

Version 0.2 defaults to Rust through rootless Podman. The earlier Electron/Python source remains for comparison and regression testing; it is not the recommended desktop runtime.

For the old host app, use Node.js 24, npm, Python 3, PipeWire tools, `wtype`, and the Electron system libraries for your distribution. CMake and a C++ compiler build local Whisper:

```sh
npm ci
node scripts/setup.mjs
VOXTUX_LEGACY_ELECTRON=1 ./voxtux
```

The default source launcher now uses Rust, so the environment opt-in is required for Electron. Do not run it concurrently with the Rust app against the same profile or keyboard. To use the legacy isolated Parakeet engine, install Docker/Compose, run `node scripts/setup-parakeet.mjs` and `docker compose build parakeet`, then select Parakeet. Container Whisper uses `docker compose build engine`.

`Containerfile.desktop` retains the old whole-app Electron/Python build. Its default image was `localhost/voxtux-desktop:0.1.0`; the current launcher builds `Containerfile.rust` instead. Old native GTK Python recorder checks and Electron/Playwright scripts do not test the new Rust app. Some old Electron/XWayland physical-pointer/focus tests were unreliable on COSMIC; the Rust suite tests its native GTK controls independently.

The JavaScript and Python unit suites remain useful compatibility checks:

```sh
npm ci --ignore-scripts
npm test
```

Legacy model tests remain in `tests/integration.test.cjs`, `tests/test_parakeet.py`, and Docker Compose test targets. Rust desktop coverage is described in [TESTING.md](TESTING.md).
