# Rootless Podman desktop

`Containerfile.rust` builds Rust 1.100.1, pinned whisper.cpp, GTK/WebKit, and both speech models into `localhost/voxtux-desktop:0.2.0`. Models run as app children in this single container. No nested engine, container API socket, or host Node/Rust runtime is needed to launch the built image. The host launcher uses Python 3.

Prepare assets with `node scripts/setup.mjs --container` and `node scripts/setup-parakeet.mjs`, then run `./voxtux-container --build`. Model files are checksum verified; whisper.cpp's source revision is verified. Cargo dependencies are locked; sherpa-onnx's build script fetches its versioned native release libraries. The build uses network access, while the app runs with `--network=none`.

The GTK recorder uses Wayland layer-shell with keyboard interactivity disabled. The dashboard is WebKitGTK in a GTK window, preserving the existing UI design. COSMIC's Wayland protocols and `wtype` provide text insertion.

Runtime uses `--userns=keep-id`, retained supplementary groups via crun, a read-only image, dropped capabilities, `no-new-privileges`, a 4 GB memory limit, and temporary writable directories. It runs as the normal user without sudo. WebKit's own sandbox is requested, but the Debian WebKit build detects container execution and disables its inner bubblewrap sandbox. The outer Podman restrictions remain; do not describe the renderer as independently sandboxed in this configuration.

Persistent mounts are the VoxTux profile and the COSMIC custom-shortcut directory. Display, PipeWire/PulseAudio, accessibility, and desktop/system D-Bus sockets connect to the graphical session. Readable keyboard devices enable double taps. These integrations grant desktop access: the container is not a boundary against a malicious desktop application. It does not mount the user's whole home or a container daemon socket. Restart after attaching another keyboard so its device is included.

File dialogs default to `~/.config/VoxTux/Files` on the host. Put WAV imports there and keep exports there. Other host folders are not mounted; files saved to temporary container directories disappear when recreated.

## Upgrade and rollback

The launcher reuses the running `voxtux-desktop` container. Build, quit, then start to use new source:

```sh
./voxtux-container --build
./voxtux-container --quit
./voxtux-container --background
```

History and preferences remain outside the image in the same version-1 JSON file. Back them up before upgrading. The old 0.1.0 image is not automatically deleted. To roll back, quit the new app, check out the previous release in a separate checkout, and use its launcher with the retained image and a backed-up profile. Do not run both versions against one profile or keyboard simultaneously.

The launcher has a lock and container ownership label, and will not remove an unrelated container with the same name. It does not manage other services. The older `Containerfile.desktop` and Docker Compose speech engines are documented under [legacy setup](LEGACY.md).
