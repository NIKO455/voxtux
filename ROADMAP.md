# Roadmap

This is a direction for contributions, not a delivery schedule. Discuss large changes in an issue before implementing them.

## Current foundation

A Rust desktop core, native GTK recorder, WebKit dashboard, resident Parakeet V3 with incremental phrase recognition, Whisper fallback, cursor insertion, configurable COSMIC shortcuts, local history, and automated core/desktop tests in rootless Podman.

## Useful next contributions

- Reliable shortcut and insertion support on additional Wayland compositors, with explicit permission handling.
- Installable `.deb`/AppImage packages, reproducible release builds, and upgrade/uninstall behavior.
- Accessibility testing, keyboard navigation, screen-reader labels, high contrast, and localization.
- More real-speech and multilingual evaluation, including Nepali/Hindi through Whisper.
- Microphone selection, error recovery, and clearer first-run setup.
- Broader incremental-recognition accuracy evaluation and optional GPU acceleration with measured resource use.
- Tests for suspend/resume, docking, display scaling, device reconnects, and worker crashes.
- An explicit import/migration tool for earlier local VoiceInk Linux profiles.

Potential later work includes hold-to-talk, a vocabulary dictionary, richer audio/history tools, and optional text enhancement. Any network-based feature must be clearly opt-in and must preserve useful offline operation.
