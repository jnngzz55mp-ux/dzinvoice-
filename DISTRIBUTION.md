# DzInvoice Distribution — Tauri 2.5.0

## Produced Tauri 2.5.0 packages

Only artifacts actually produced in this environment are listed here.

| Platform | Package | Size | SHA-256 |
|---|---|---:|---|
| macOS x64 (unsigned) | `desktop/dist-tauri/DzInvoice_2.5.0_x64.dmg` | 4.8 MB | `0c09101db92955a75de2b821fc52c0016c0026b41882b61ddc6c66a3e18ea521` |

## Packages not produced locally

- Windows x64 NSIS was not produced on this macOS host.
- Linux x64 AppImage and DEB were not produced on this macOS host.
- macOS ARM64 was not produced on this x64 macOS host.

The complete matrix for native builds is prepared in `.github/workflows/desktop-release.yml`:

- `windows-latest` → NSIS x64 (`x86_64-pc-windows-msvc`)
- `ubuntu-22.04` → AppImage x64 and DEB x64 (`x86_64-unknown-linux-gnu`)
- `macos-latest` → DMG x64 (`x86_64-apple-darwin`)
- `macos-latest` → DMG ARM64 (`aarch64-apple-darwin`)

The workflow has not been run in this environment, so no Windows, Linux or macOS ARM64 rows are listed above. Triggering it (via **Run workflow** or a `v*` tag) builds the packages on native runners, attaches them to a draft GitHub release, and uploads them as downloadable workflow artifacts.

Windows WebView2 is configured as `offlineInstaller`, so the NSIS installer includes the runtime without requiring a live download. macOS and Windows packages remain unsigned because no Apple or Windows signing certificate is configured.

## Linux CI dependencies

The workflow installs:

- `build-essential`
- `curl`
- `file`
- `libwebkit2gtk-4.1-dev`
- `libappindicator3-dev`
- `libssl-dev`
- `libxdo-dev`
- `librsvg2-dev`
- `patchelf`
- `wget`
- `xdg-utils`

## Legacy Electron packages

Electron 2.4.1 artifacts are kept separately in `desktop/legacy-electron-2.4.1/` and are explicitly not Tauri 2.5.0 releases:

- `desktop/dist/` has been removed.
- Legacy DMG, NSIS, AppImage and DEB files remain under `desktop/legacy-electron-2.4.1/` for reference only.

## Tauri source layout

- `desktop/src-tauri/` — Tauri 2 Rust shell and migration commands.
- `desktop/src/` — framework-free DzInvoice interface copy.
- `desktop/src-tauri/tauri.conf.json` — identifiers, window, icons, bundle targets and Windows offline WebView2 installer.
- `desktop/src-tauri/capabilities/default.json` — least-privilege dialog/opener/core capabilities.
- `desktop/src-tauri/Info.plist` — macOS camera usage description.

## Electron data migration

On the first Tauri launch, `storage_read` checks `dzinvoice_db_v2.json` in the Tauri app-data directory (`com.dzinvoice.desktop`). If absent, it migrates:

- macOS: `~/Library/Application Support/DzInvoice`
- Windows: `%APPDATA%/DzInvoice`
- Linux: `~/.config/DzInvoice`

It also moves/copies `dzinvoice_db_v2.backup.json`, language and lock-state files when present.

## macOS verification

- Tauri `.app` and unsigned DMG were produced on macOS.
- Open `DzInvoice_2.5.0_x64.dmg`, drag DzInvoice to Applications, open it, then allow it in macOS Privacy & Security if Gatekeeper warns that the app is unsigned.

## CI rebuild

From GitHub Actions:

1. Open **Actions → DzInvoice Desktop Release**.
2. Choose **Run workflow**.
3. Enter a release tag such as `v2.5.0`.
4. Download the `dzinvoice-windows`, `dzinvoice-linux`, `dzinvoice-macos-x64`, and `dzinvoice-macos-arm64` artifacts, or take the assets from the draft GitHub release.

Tag push also starts the workflow:

```bash
git tag v2.5.0
git push origin v2.5.0
```

## Local rebuild

macOS (use `CI=true` if Finder/Spotlight holds the temporary DMG volume busy):

```bash
cd desktop
npm ci
CI=true npm run tauri build
```

Windows (native runner):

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

Direct Rust/Cargo commands:

```bash
cd desktop/src-tauri
cargo tauri dev
cargo tauri build
```

## Source preservation

The web app in this repository (`app/`, deployed as `public/app/`) was not modified. `desktop/src/` is the desktop copy and contains Tauri-specific integration code (`tauri.js`); it is separate from the web app.
