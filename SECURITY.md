# Security and privacy

## Report a vulnerability

Use GitHub's [private vulnerability reporting](https://github.com/NIKO455/voxtux/security/advisories/new). Include the affected commit/version, environment, reproduction steps, impact, and a minimal proof of concept without real transcripts or credentials. Do not open a public issue for an unpatched vulnerability or post exploit details before maintainers have had a chance to investigate.

This is a volunteer project. The current `main` branch is the supported development target; older snapshots have no promised security backports. There is no guaranteed response time, security audit, or bug bounty. If private reporting is temporarily unavailable, open a public issue asking for a private contact route without disclosing the vulnerability itself.

## Trust boundaries

- Electron renderers use context isolation, sandboxing, a restricted CSP, and an explicit IPC allowlist. Do not disable these to fix a setup problem.
- The keyboard helper requires read access to evdev devices for double taps. That permission can expose input from other applications to software running as that user. Prefer your compositor's shortcut command if you do not want to grant device access. VoxTux does not grant access itself or run as root.
- Automatic insertion uses `wtype`. The destination field must remain focused. Control characters become spaces, and VoxTux does not intentionally send Enter. This is not a guarantee against every application's custom behavior; do not dictate sensitive text into an uncertain destination.
- History is plaintext with owner-only file access, not encrypted storage. Other processes running as your user and your backup software may be able to read it. Clipboard managers can retain copied text independently.
- Model downloads are hash checked. Docker inference uses no network, mounts, or published ports; it runs without capabilities and with memory/CPU/process limits. Docker installation and daemon access are separate trust decisions.
- Recordings are kept in memory, but swap files and crash dumps are controlled by the operating system. Cancelling discards the app's recording and prevents a late result from being saved or inserted.

## Sharing diagnostics

Use synthetic or public speech fixtures, a temporary profile, and a dedicated text window. Remove names, private text, account identifiers, file paths, and tokens from screenshots and logs. Do not upload your `history.json`, `.runtime/`, or microphone recordings to an issue unless you have deliberately chosen appropriate non-sensitive material.
