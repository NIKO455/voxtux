# Changelog

## 0.1.0 — Initial public preview

- Extracted the Linux implementation into the independently named VoxTux project, with VoiceInk attribution and GPL-3.0-only licensing.
- Added self-contained assets, source installation, an optional desktop/autostart installer, contributor documentation, and CI.
- Included local Whisper Base and Docker Parakeet V3, a reusable model worker, provisional live words, and automatic insertion.
- Included double Alt/Ctrl and custom COSMIC shortcuts, configurable recorder button order, and a Finish control that does not open the dashboard.
- Included history, copy/search/delete/export, WAV imports, worker/cancellation tests, and real desktop test scripts.

This is a source preview. Binary packages, automatic updates, and broad compositor/language validation are not included.

Known limitation: the native COSMIC desktop suite intermittently fails on focus or physical Finish clicks. Keyboard finish/insertion and renderer button tests pass; full desktop reliability is not claimed for this preview.
