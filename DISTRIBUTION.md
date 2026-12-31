# DzInvoice Distribution — Tauri 2.6.0

## Tauri 2.6.0 packages produced so far

Only packages actually built and checked for 2.6.0 are listed here.

| Platform | Package | Exact size | SHA-256 |
|---|---|---:|---|
| macOS x64 (unsigned) | `desktop/dist-tauri/DzInvoice_2.6.0_x64.dmg` | 5,116,341 bytes (4.88 MiB) | `65721c740927e7eb00d9e76f100c2fe272af5a3bc48eca741261da85e77de84a` |

### 2.6.0 build and verification status

- Built locally on macOS x86_64 with `CI=true npm run tauri build`.
- `hdiutil verify` reports the DMG checksum is valid.
- The mounted app bundle reports version `2.6.0`, identifier `com.dzinvoice.desktop`, and an x86_64 executable.
- The macOS package is unsigned. The app was not launched from this newly built DMG, and an actual printer was not tested.
- Windows x64 NSIS, Linux x64 AppImage/DEB, and macOS ARM64 have **not** been built for 2.6.0.
- The desktop source changes and 2.6.0 version bump are local and have not been pushed. The CI workflow must receive them before Windows/Linux/ARM64 artifacts can be produced.

## Previous release: Tauri 2.5.0

These are verified package files from the previous release; do not treat them as 2.6.0 builds.

| Platform | Package | Exact size | SHA-256 |
|---|---|---:|---|
| Windows x64 (unsigned NSIS) | `DzInvoice_2.5.0_x64-setup.exe` | 301,791,691 bytes (287.81 MiB) | `90f94b4569dd9b8dcba2e6ce3c87862e1c513622e339794771bd1a17b546746f` |
| Linux x64 AppImage | `DzInvoice_2.5.0_amd64.AppImage` | 83,479,032 bytes (79.63 MiB) | `9730bbe00b6f1e0d7abd6b6a1176dcb9f55d527b2692141ce766a22030004f69` |
| Linux x64 DEB | `DzInvoice_2.5.0_amd64.deb` | 5,406,904 bytes (5.16 MiB) | `584c07010f861654f7754626d63ed48fe3b99f102c3275299ce2ebc9de68537b` |
| macOS x64 (unsigned, CI) | `DzInvoice_2.5.0_x64.dmg` | 5,055,184 bytes (4.82 MiB) | `bfa9f603c3df645497f895ef9133f08cd6d90e3ec5e82c660db7fdbc2140114c` |
| macOS ARM64 (unsigned, CI) | `DzInvoice_2.5.0_aarch64.dmg` | 4,986,599 bytes (4.76 MiB) | `0eea337b2c04e7bc309a944ea812d394db2f6a2fab4d4f5548b5511304b34e00` |
| macOS x64 (unsigned, local fallback; not the CI asset) | `desktop/dist-tauri/DzInvoice_2.5.0_x64.dmg` | 5,069,282 bytes (4.83 MiB) | `0c09101db92955a75de2b821fc52c0016c0026b41882b61ddc6c66a3e18ea521` |

GitHub Actions run [#52926998645](https://github.com/jnngzz55mp-ux/dzinvoice-/actions/runs/52926998645) completed successfully for all four 2.5.0 matrix jobs. The old Windows/DMG files passed the recorded file/image integrity checks; the Linux DEB metadata reported architecture `amd64` and dependencies `libwebkit2gtk-4.1-0` and `libgtk-3-0`. Runtime installation was not tested on Windows or Linux.

## 2.6.0 targets and CI

`.github/workflows/desktop-release.yml` builds the following on native GitHub Actions runners:

- `windows-latest` → Windows x64 NSIS (`x86_64-pc-windows-msvc`)
- `ubuntu-22.04` → Linux x64 AppImage and DEB (`x86_64-unknown-linux-gnu`)
- `macos-latest` → macOS x64 DMG (`x86_64-apple-darwin`)
- `macos-latest` → macOS ARM64 DMG (`aarch64-apple-darwin`)

Linux dependencies installed by the workflow: `build-essential`, `curl`, `file`, `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `libssl-dev`, `libxdo-dev`, `librsvg2-dev`, `patchelf`, `wget`, and `xdg-utils`.

The workflow currently exists on GitHub from the 2.5.0 commit, but these local 2.6.0 changes have not been pushed, so **do not tag or dispatch yet**. After the 2.6.0 source is committed and pushed to `main`, push the release tag:

```bash
git tag v2.6.0
git push origin v2.6.0
```

This runs the workflow and uploads Windows, Linux, macOS x64, and macOS ARM64 artifacts to the draft release. Add hashes to the table only after downloading and hashing the actual package files.

## Local rebuild

macOS:

```bash
cd desktop
npm ci
CI=true npm run tauri build
```

Windows (native Windows runner):

```powershell
cd desktop
npm ci
npm run tauri build
```

Linux (Ubuntu 22.04):

```bash
cd desktop
sudo apt-get update
sudo apt-get install -y build-essential curl file libwebkit2gtk-4.1-dev libappindicator3-dev libssl-dev libxdo-dev librsvg2-dev patchelf wget xdg-utils
npm ci
npm run tauri build
```

## Data migration and source preservation

On first Tauri launch, `storage_read` checks `dzinvoice_db_v2.json` in the Tauri app-data directory (`com.dzinvoice.desktop`). If absent, it migrates from macOS `~/Library/Application Support/DzInvoice`, Windows `%APPDATA%/DzInvoice`, or Linux `~/.config/DzInvoice`, including backup and settings files when present.

The original web app (`app/`, deployed as `public/app/`) was not modified. The Tauri renderer is separate under `desktop/src/`. Electron 2.4.1 packages remain in `desktop/legacy-electron-2.4.1/` and are not part of either Tauri release. macOS and Windows builds remain unsigned because no signing certificates are configured.
