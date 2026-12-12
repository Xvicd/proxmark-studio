# Proxmark Studio

[Русская версия](README.md) · [Documentation](docs/README.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

A Windows desktop studio for **Proxmark3 Easy / RDV4**. It does not reimplement RFID protocols: it drives the official **Iceman** client (`proxmark3.exe`) over stdin/stdout and adds a UI, Safe Write, dumps, recipes, diagnostics and RFID tools.

> Use only your own tags and authorized systems. Make a backup before writing. A wrong sector trailer, T5577 block 0 or firmware image can brick a card or device.

## Screenshots

![Write and Safe Write](docs/screenshots/write.png)

![T5577 tools](docs/screenshots/tools.png)

## Highlights

- Device diagnostics (`hw version`, `hw tune`, `hf/lf search`) with structured cards.
- Full Iceman command catalog (1024 commands, 1025 help entries) and a parameter builder.
- Dump library, HEX viewer, dump comparison, MIFARE cards, Chameleon Ultra JSON export.
- **ACL audit** for MIFARE dumps: access bits, transport config, readable Key B and default keys.
- **Key recovery** tab under Dictionaries: `autopwn`, `darkside`, `nested`, `hardnested`, `staticnested` with live log and key export to a dictionary.
- **Safe Write** for MIFARE Classic and NDEF: backup + size/UID check → write → verify → rollback; rollback is refused if the tag UID changed.
- NDEF editor: URL, text, vCard, WiFi, raw file.
- T5577/LF tools: detect, dump, read/write block, restore, `--verify`.
- Trace Viewer and a basic signal graph.
- Built-in and user recipes, dictionaries, firmware flashing wizard.
- **Usability**: Beginner/Expert mode, onboarding, "Read card" wizard, "Safe Write" wizard, command palette (search button / `F2`), error hints, visual sector map, HTML reports and drag & drop.
- RU/EN UI, dark/light themes.

## Automation

- **`proxmark-studio-cli`** — headless commands, dumps, ACL and dictionaries with `--json`.
- **`proxmark-studio-mcp`** — local stdio MCP server for OpenCode and agents: `pm3_run`, `hf_search`, `dump_*`, `acl_audit`, Safe Write, `key_recover`, dictionaries. Writes require `confirm: true`.
- See [docs/MCP.md](docs/MCP.md) and [docs/CLI.md](docs/CLI.md).

## Requirements

- Windows 10 (1903+) / Windows 11, x64.
- WebView2 Runtime.
- Proxmark3 Easy or RDV4 (RDV4 untested).
- Iceman client **v4.23346** (capabilities **v11**) or compatible.
- USB-CDC driver.

The Iceman client and firmware are **not bundled**; they are separate GPL-3.0 components.

## Quick start

From a release:

1. Download `Proxmark Studio_0.4.1_x64-setup.exe` (per-user, `%LOCALAPPDATA%`, no admin) or `.msi` (per-machine, `Program Files`, admin required).
2. Install and launch.
3. Set the `proxmark3.exe` path and COM port.
4. Connect and refresh the command catalog.

Installers are unsigned — verify SHA256 against the release. There is no portable ZIP in 0.4.1.

From source:

```powershell
npm install
npm run tauri:dev
```

Release build:

```powershell
npm run tauri:build
```

See [docs/INSTALL.md](docs/INSTALL.md) and [docs/BUILD.md](docs/BUILD.md).

## Safety

- Safe Write creates a backup, checks its size and the tag UID, verifies the write and rolls back on mismatch. If the tag UID changed, rollback is refused.
- T5577 block 0 is configuration; block 7 is the password. Do not write random data.
- NTAG CC/lock bits are OTP/irreversible; formatting a clean NTAG needs a backup.
- MIFARE sector trailers can lock a sector if access bits or keys are wrong.
- Firmware flashing: do not unplug USB; use images for the correct board and version.
- No telemetry. Network access is limited to GitHub API, releases and user-provided dictionary URLs through a Rust proxy. See [SECURITY.md](SECURITY.md) and [docs/PRIVACY.md](docs/PRIVACY.md).

## Tested hardware

| Component | Result |
|---|---|
| Proxmark3 Easy, client v4.23346, capabilities v11 | `hw version`, `hw status`, `hw tune`, `hf search` |
| NTAG213 (144 B) | NDEF Text/vCard/WiFi, Safe Write, restore |
| T5577 (EM4100-compatible) | detect, dump, read, write block with `--verify`, restore |
| MIFARE Classic 1K (Fudan FM11RF08S) | dump, Safe Write with and without a key file, restore |

More: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Development

```powershell
npm run check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
npm audit --omit=dev
```

`proxmark-studio-mock` is test-only and is not shipped.

## License

**GPL-3.0-or-later**. The Iceman client is a separate GPL-3.0 program and is not included in this repository or installer. See [LICENSE](LICENSE) and [THIRD_PARTY.md](THIRD_PARTY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities via GitHub Security Advisories.

---

**Disclaimer.** This project is intended for your own tags and systems where you have permission. The authors are not responsible for use against third-party systems, data loss, or hardware damage.
