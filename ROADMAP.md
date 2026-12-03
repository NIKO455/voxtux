# Roadmap

This is a direction for contributions, not a delivery schedule. Discuss large changes in an issue before implementing them.

## Current foundation

Offline dictation, resident Parakeet V3 inference, Whisper fallback, provisional live text, cursor insertion, configurable COSMIC shortcuts, a compact recorder, local history, and automated core/desktop tests.

## Useful next contributions

- Reliable shortcut and insertion support on additional Wayland compositors, with explicit permission handling.
- Installable `.deb`/AppImage packages, reproducible release builds, and upgrade/uninstall behavior.
- Accessibility testing, keyboard navigation, screen-reader labels, high contrast, and localization.
- More real-speech and multilingual evaluation, including Nepali/Hindi through Whisper.
- Microphone selection, error recovery, and clearer first-run setup.
- Faster incremental recognition and optional GPU acceleration with measured resource use.
- Tests for suspend/resume, docking, display scaling, device reconnects, and worker crashes.
- An explicit import/migration tool for earlier local VoiceInk Linux profiles.

Potential later work includes hold-to-talk, a vocabulary dictionary, richer audio/history tools, and optional text enhancement. Any network-based feature must be clearly opt-in and must preserve useful offline operation.
- Resolve the intermittent COSMIC native-pointer/focus failures documented in [testing status](docs/TESTING.md#current-standalone-verification); keyboard finishing is the current workaround.
