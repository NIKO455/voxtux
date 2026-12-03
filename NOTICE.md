# Project provenance

VoxTux is maintained by Bhupendra Kathayat ([NIKO455](https://github.com/NIKO455)).

The project started as a Linux implementation developed alongside [VoiceInk by Pax](https://github.com/Beingpax/VoiceInk), using its UI design, source, and dictation workflow as references. The reference checkout was commit `c7a2e275` (2026). Upstream authors retain their rights in their work.

The Linux implementation replaces the macOS platform stack with Electron, PipeWire capture, Wayland text insertion, a passive evdev gesture observer, COSMIC shortcut integration, and local or Docker speech recognition. It includes its own history store, resident Parakeet worker, test suite, desktop installer, and editable microphone icon. VoxTux does not include the upstream macOS app, its logo, signing credentials, paid distribution, or update service.

The adaptation is distributed under GNU GPL version 3 only. The complete license is in [LICENSE](LICENSE). An unchanged copy of the abbreviated upstream license notice is retained at [LICENSES/VoiceInk-LICENSE.txt](LICENSES/VoiceInk-LICENSE.txt); that upstream notice links to the complete GPLv3 text.

Initial standalone publication: 2026. Changes from the local VoiceInk Linux prototype include the VoxTux identity, independent asset paths, portable setup and desktop installation, community documentation, and CI. Subsequent changes are recorded in Git history and [CHANGELOG.md](CHANGELOG.md).

VoiceInk, NVIDIA, OpenAI, Electron, and System76 names are used for attribution or compatibility information. Their owners do not sponsor or endorse VoxTux. Project names are not a grant of trademark rights.
