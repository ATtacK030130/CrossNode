# Desktop installation and updates

Crossnode's installed Windows x64 build uses the official Tauri updater and a per-user NSIS installer. Development checkouts retain their existing build/start flow. An unsigned local installer has in-app updates disabled.

## User experience

Settings → About & updates shows the installed version, update notes and download progress. A configured installed build checks once after startup, at most once per day. Download and installation each require an explicit user action. A failed check does not interrupt conversations. Cancel is available while downloading.

Before installation, Crossnode rejects new work and checks running/preparing sessions, queued messages, goals, tools, commands, terminals, browser previews, project services and the shared connection service. Busy results release the gate immediately and list what needs attention. The user completes or stops this work through its normal controls, then retries. The updater never pauses goals or kills an Agent to obtain an idle window.

When idle, the Host creates consistent SQLite checkpoints, records their hashes, and acknowledges a short-lived preparation lease. The native application accepts only a fresh lease and waits for the Host's actual successful exit. A timeout or unsuccessful shutdown prevents installation. Downloaded artifacts are verified by Tauri before installation.

## Data and recovery

- Application files: the installer directory, with a sibling `runtime/` containing Node 24, Host, UI, helpers, runner code and production dependencies.
- Installed data: `%LOCALAPPDATA%/CrossnodeWorkstation/installed/stable`, independent of the application version and install path.
- Shell logs and installation marker: the sibling `stable.control` directory. The shell never pre-creates an uninitialized data directory.
- Checkpoints: `update-checkpoints/` under the selected workbench state directory. They cover the catalogue and registered project operation databases, with a manifest. Project files and credential vaults are not copied. Credentials stay in their original vault.
- An interrupted file switch retains `stable.control/.installing`. The next installed launch refuses to open databases and asks the user to rerun the installer to repair the application. Successful installation clears the marker. No automatic database rollback or silent blank-workbench fallback occurs.
- Before clearing this marker, the installer checks the desktop executable's product version and every runtime file against the shipped hash manifest. This detects incomplete copies; it is not an atomic directory swap.
- This version supports data schema 1. Unknown/newer schemas fail before opening the Host. A schema change needs an explicit migration design and tests; changing the manifest alone does not enable it.

Development workbench data is not adopted automatically. To retain an existing workbench, close its application and explicitly select its Host configuration **before the first installed launch**, using the bundled Node runtime:

```powershell
& '<install-directory>\runtime\node.exe' '<install-directory>\runtime\scripts\adopt-workbench.ts' --config '<existing-host-config.json>'
```

Adoption stores a validated reference to the existing data; it does not move, copy or delete it. Active applications and already-initialized installed data are rejected. Keep the original data location available.

For a manual install or repair, first close Crossnode and stop its shared connection service. The standard NSIS installer has its own running-process handling, including forced closure in silent/passive mode; manually invoking it does not run Crossnode's in-app task/checkpoint gate. Do not use a silent installer command as a substitute for the application's update flow.

## Build and release

The canonical version, data schema, pinned Node version and repository are in `release.json`. Version validation requires the npm and native versions to match.

```powershell
npm ci --ignore-scripts
npm run check
npm run validate:release
npm run build:installed-runtime
npm run validate:release -- --runtime dist/installed/runtime --smoke
# Local installer only; updates remain disabled:
npm run build:installer -- --runtime dist/installed/runtime --unsigned
```

The installer build uses a separate Cargo target and does not replace the running development EXE. Runtime staging builds into its own output tree and excludes local account data, sessions, caches and development toolchains. Node comes from the pinned official release and is checked against its SHA-256 inventory. FFmpeg/FFprobe are optional; explicit binary and redistribution-notice paths are required to include them.

For production, create and retain a Tauri updater signing key using the official Tauri CLI. Store the private key in the GitHub Actions secret `TAURI_SIGNING_PRIVATE_KEY`, its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the corresponding public key in `CROSSNODE_UPDATE_PUBKEY`. Do not commit private keys or paste them into conversations. Losing this key requires a deliberate manual recovery/reinstallation path; silently replacing it breaks trust for existing installations.

### Local Windows signing vault

`scripts/update-signing.ts` provides an explicit, local signing workflow. It does not run during ordinary builds or app startup, and does not upload GitHub secrets. Use `init` only when deliberately creating the signing identity for a release channel; never create a replacement merely because an existing identity cannot be unlocked.

```powershell
# Explicitly create a new identity only if no local vault exists:
node scripts/update-signing.ts init
# Show only the vault path and public-key fingerprint:
node scripts/update-signing.ts status
# Verify DPAPI unlock and an official Tauri sign/verify round trip:
node scripts/update-signing.ts smoke
# Export a portable encrypted backup; enter and confirm the password in the terminal:
node scripts/update-signing.ts export --out '<private-backup-directory>\crossnode-updater.backup.json'
# Restore that identity under another Windows user/machine, only if no local vault exists:
node scripts/update-signing.ts import --file '<private-backup-directory>\crossnode-updater.backup.json'
# Sign an installer with the saved identity, without setting global environment variables:
node scripts/update-signing.ts build --runtime dist/installed/runtime --out dist/signed-local
```

The vault is `%LOCALAPPDATA%/CrossnodeReleaseKeys/updater.vault.json`, outside the checkout. Its directory is restricted to the current Windows user. Initialization captures the official Tauri CLI's `signer generate --ci` output in a private pipe, verifies the new pair with a disposable non-release payload, and encrypts the private key with Windows **CurrentUser DPAPI**. This flow uses no additional Tauri key password; DPAPI protects the persisted private key. Neither the private key nor a password is passed in command arguments, printed, or written as a plaintext key file. Existing vaults are never silently overwritten.

If an MSIX-hosted terminal virtualizes `LOCALAPPDATA` and path verification rejects that location, explicitly choose a non-virtualized private directory. Every command supports `--directory <absolute-path>`, for example `node scripts/update-signing.ts init --directory "$env:USERPROFILE\.crossnode-release-keys"`. Use that same option for subsequent status, smoke, backup and build commands. This selects a location; it does not move or replace an existing identity. Linked-path rejection remains in effect.

Signing unlocks the key only in process memory and supplies it through environment variables to the fixed Tauri signer or installer-build child process. It does not mutate the parent process environment. Child output is withheld, including on failure, because upstream tools may print key material. The result reports only the vault path and public-key fingerprint. These controls do not protect against malicious processes running as the same Windows user or an administrator.

DPAPI binds the local vault to its Windows user context: copying `updater.vault.json` alone is **not** a portable backup. Use `export` to create a separate password-encrypted backup before publishing a release trusted by installed clients. The backup uses Node's scrypt (`N=131072, r=8, p=1`, random 16-byte salt) and AES-256-GCM (random 12-byte nonce). Its format, KDF parameters and public-key fingerprint are authenticated with the ciphertext. No plaintext private key is exported, and an existing backup file is never overwritten.

The CLI accepts backup passwords only from an interactive terminal with echo disabled, never from command arguments, ordinary environment variables or piped input. Use a strong unique password of at least 12 characters. The owner must retain both the encrypted backup and its password, preferably in separate protected locations; **do not send either the password or private key through chat**. Losing both the local usable vault and a recoverable backup loses the signing identity.

`import` authenticates the password-protected backup, matches its public-key fingerprint and verifies the actual key pair with the official Tauri signer before saving a new CurrentUser DPAPI vault. It rejects incorrect passwords, tampering and an existing local vault. Compare `status` fingerprints and test recovery on a disposable account or separate machine before relying on the backup. Automated tests verify restoration into a separate temporary vault; they do not substitute for owner acceptance on another Windows account/machine.

This helper does not rotate keys or provision GitHub Actions secrets. Configure those separately through a deliberate private process. A broken local vault fails rather than generating a new identity. Automated tests use disposable local identities and do not establish a production signing identity.

`.github/workflows/release.yml` builds signed artifacts for this repository and creates a **draft** release only. It requires keys, validates version/tag agreement, tests the runtime and verifies artifact signatures. Review and test the draft before publication. Release assets include the installer, its signature, `latest.json` and a build report. GitHub's newest published stable release supplies the update manifest. Never publish a release containing only source archives as the latest stable update release.

The manifest includes `schema_version` and `min_reader_schema`, alongside Tauri's version, notes, signature and `windows-x86_64` artifact URL. The client accepts only HTTPS artifact URLs under the fixed Crossnode release repository, rejects unsupported schemas, and verifies the signed version through the official updater. Updater signatures are distinct from Windows Authenticode signing; a build without Authenticode may still show a Windows publisher warning.

Official references: [Tauri updater](https://v2.tauri.app/plugin/updater/) and [Windows installer](https://v2.tauri.app/distribute/windows-installer/).

## Release acceptance

Before the first public installed release, verify fresh installation and a signed N → N+1 update in a disposable Windows account or VM. Include installation interruption/repair, busy tasks, shutdown failure, tampered signatures, a wrong signing key, and missing network access. Confirm that conversation history and adopted data remain intact after restart. These checks are separate from source/unit/UI tests; a successful build alone is not installation acceptance.
