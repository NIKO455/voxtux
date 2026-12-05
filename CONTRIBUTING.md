# Contributing to VoxTux

Thank you for helping make Linux dictation more useful. Code, documentation, accessibility improvements, translations, reproducible bug reports, and desktop testing are welcome.

## Before starting

Read the [README](README.md), [roadmap](ROADMAP.md), [architecture](docs/ARCHITECTURE.md), and [Code of Conduct](CODE_OF_CONDUCT.md). Search existing issues before opening a new one. For a large feature or new dependency, discuss the proposed behavior in an issue first so maintainers can help settle scope.

Use the issue forms for bugs and feature ideas. Include your distribution, desktop/compositor, X11 or Wayland session, model/backend, relevant versions, expected behavior, and steps to reproduce. Remove private transcripts, home-directory names, tokens, and unrelated application data from logs and screenshots. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Development

Fork the repository, clone your fork, and create a branch for one focused change. Follow the Rust/Podman setup in the README. Core Rust tests need Rust 1.100.1, but no models or desktop:

```sh
cargo fmt --manifest-path rust/Cargo.toml --check
cargo test --manifest-path rust/Cargo.toml --locked --no-default-features
```

Full desktop compilation and Clippy need GTK/WebKit development libraries; `Containerfile.rust-build` provides them. The retained JavaScript/Python compatibility suite uses Node.js 24 and Python 3 (`npm ci --ignore-scripts && npm test`).

Run the additional checks appropriate to your change in [docs/TESTING.md](docs/TESTING.md). Capture/shortcut/insertion changes need real desktop verification; document what you tested and what you could not test. Engine/model changes need representative speech, quiet/silent audio, cancellation, and resource-limit checks. Do not claim language or compositor support from unit tests alone.

Keep changes small, use the surrounding code style, and avoid unrelated formatting. Use Rust `Command` or JavaScript `spawn`/`execFile` argument arrays rather than interpolated shell commands. Preserve cancellation, the 15-minute recording limit, duplicate-stop protection, focus behavior, and literal Unicode insertion. Audio and transcripts must not enter logs, telemetry, test artifacts, or public reports by default. Keep dashboard access behind both the Rust and JavaScript bridge allowlists; never expose internal or test RPC in production.

Do not commit dependencies, model weights, private recordings, personal history, `.env` files, secrets, or generated build output. Keep lockfiles and relevant notices in sync when changing dependencies. New runtime dependencies should have a clear purpose and compatible licensing.

## Pull requests

Explain the user-visible problem, the resulting behavior, and how you verified it. Add a screenshot for a visible UI change using a temporary profile. Add a meaningful regression test for behavioral fixes where practical. Complete the PR template and respond to review feedback.

Maintainers may request revisions or decline changes that are out of scope, untested, incompatible with the license, or difficult to maintain. Passing CI is necessary but does not guarantee acceptance. Contributors retain rights in their contributions; by submitting code, original assets, or documentation for inclusion, you agree that your contribution is available under this repository's GPL-3.0-only license. Submit only material you have the right to license, and preserve third-party attribution. No copyright assignment or separate contributor agreement is required.

## Maintainer and release process

[NIKO455](https://github.com/NIKO455) currently maintains the project and makes final merge/release decisions. The workflow is public issues and reviewed pull requests. Maintainership can expand as regular contributors join; it is not granted automatically by contributing.

Before tagging a release, update the changelog, run relevant tests on a real desktop, verify clean installation, review licensing and dependency changes, and document remaining limitations. Binary packaging and automatic releases are future work. Keep release claims tied to evidence.
