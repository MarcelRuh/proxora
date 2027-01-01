# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [2.7.12] – 2027-01-01

### Added

- Choose Atlas for a light workspace with a desktop toolbar and a grid of hosts. Preview all six designs at sign-in or in Settings → Appearance. Existing selections are preserved.

### Changed

- Give Operator compact host rows, Atelier a split report, Brutal high-contrast tiles and Harbor circular resource gauges. Improve keyboard navigation and contrast on small screens.

### Fixed

- Restore keyboard focus when closing the mobile menu and keep the sign-in form reachable in short desktop windows.
- Improve the contrast of ZFS messages and console controls. Give the VNC clipboard, reconnect and fullscreen controls accessible names.

## [2.7.11] – 2026-12-31

### Added

- Show database backup and restore checks, update status and catalog availability on the dashboard. Report backup failures, overdue checks and recovery through existing notifications.
- Restore daily PostgreSQL archives in a disposable local cluster before retention. Check a fresh backup before pending schema migrations on existing databases. Allow space for both copies and recreate the app and backup services when upgrading.
- Search the audit log by action, user, target, IP or host. Filter by outcome and load older results.

### Fixed

- Withhold static IP suggestions and reject unverified addresses while inventory on an overlapping host is incomplete. Unknown host subnets are treated as overlapping. Retry conflicts without resubmitting the guest.
- Show the last valid Community Scripts catalog during refresh, recover quickly from slow sources, reject incomplete API pages and back off after failures.
- Name the four console controls for screen readers. Avoid reopening desktop login, API and download URLs. Require native user confirmation to install a desktop update and restart.

### Maintenance

- Update Next.js, Prisma and affected npm dependencies. Pin two transitive packages for Prisma 6.19.3 and recheck the overrides on Prisma upgrades.
- Run Chromium smoke tests and Rust checks in CI. Check release files, checksums, desktop signatures and updater mappings before publishing.
- Remove unused helpers and the redundant guest start path. Share desktop build steps across platforms and limit signing credentials to release builds.

## [2.7.10] – 2026-12-25

### Upgrade note

- Before the first self-update from 2.7.9 or earlier, move manual dumps and custom files outside the installation directory. The old updater still runs for that upgrade. Automatic backups in the separate Docker volume are unaffected.

### Fixed

- Community Scripts now loads the public catalog when the database is unavailable or returns no entries. This catalog may omit CPU, memory, disk, port and documentation details. Empty responses no longer replace a working catalog. A failed load shows a retry button.
- Testing scripts show a warning and use the DevScripts repository after confirmation. Reconnecting the console no longer resends a confirmed installation command.
- Guest creation now reports inventory failures on the selected host, accounts for DHCP addresses on mixed networks and keeps late inventory responses from replacing newer data. Static IP suggestions respect subnet boundaries. Incomplete target config checks can be retried using cached results. LXC rejects a gateway that matches the guest address.
- VM and LXC forms offer retries, preserve manual input and load media without a second guest scan. Field labels and primary button contrast have been improved. Shared page previews use the configured server origin.
- Self-updates preserve unrelated files at the installation root, recover from interrupted runs, enforce download timeouts and stop active pulls and Compose jobs before unlocking on interruption. When another service fails after an app replacement, the updater keeps the version pin aligned with the deployed image. The restore smoke test cleans up its own temporary database on failure.

### Changed

- CI checks updater scripts and Compose files, uses an Intel macOS runner on the second attempt and verifies required bundles and signatures before generating the desktop update manifest.

## [2.7.9] – 2026-12-23

### Changed

- VM, LXC and clone forms now search from VMID 253 down to 100, even when higher IDs are in use. Static IP suggestions also skip known occupied addresses and the gateway on the selected network.
- If the range is exhausted, the ID field stays empty and explains how to enter an ID manually. IDs 254 and 255 remain reserved. Existing guests keep their IDs.

### Fixed

- Reopening a form refreshes the suggested ID so a recent allocation can be taken into account.
- The release script now updates the desktop npm lockfile along with the app version.

## [2.7.8] – 2026-12-23

### Changed

- With upgrade and console rights, the dashboard and Updates page send `apt dist-upgrade && apt autoremove -y` once at the host root prompt. Confirm the upgrade in the terminal. Refresh package lists first and check for a required reboot afterwards. Upgrade-only grants keep the built-in Proxmox command.
- New VMs, containers and clones reserve VMIDs 254 and 255 in the form and API. The next suggested ID after 253 is 256. Existing guests keep their IDs. Restores can retain an original or existing reserved ID. Third-party scripts choose their own IDs and now show a warning before launch. For static container addresses, the suggestion accounts for the selected network and its gateway.
- The web build bundles the four fonts locally. CI checks the syntax of every shell script individually and rejects new ESLint warnings.
- React forms preserve manual choices when host data refreshes. Guest creation follows each task individually and ignores late replies from previous requests. Language and theme changes sync across tabs.

### Fixed

- Manual SQL exports now use PostgreSQL 16 tools. The nightly service prunes only dated backups after a verified save and keeps all backups when retention is invalid.
- Self-update cleanup leaves unrelated Docker resources intact even under disk pressure. The web build no longer traces the entire project for runtime update files.
- Prisma now reads its seed command from `prisma.config.ts`. Version bumps also update the desktop Cargo lockfile.
- WireGuard status keeps separate rows for all peers and omits preshared keys. Compose starts the updated script even with an older cached sidecar image.

## [2.7.7] – 2026-12-09

### Added

- Nightly database backups: the new `proxora-backup` service writes a `pg_dump` to the `proxora_backups` volume every day after `BACKUP_HOUR` (default 3) and keeps the newest `BACKUP_KEEP` dumps (default 7). Each dump is checked with `pg_restore --list` before it is kept. Restore steps are in `docs/deployment.md`.
- Log rotation for all Compose services (`json-file`, 10 MB × 3 files). Before, Docker kept container logs without a limit.

### Fixed

- Installer: the 2.7.6 release still pinned `PROXORA_VERSION=2.7.5`, so fresh installs and installer re-runs started the 2.7.5 image. It now pins the release version again.
- WireGuard sidecar: it tried every few seconds to add a TCP MSS rule to the `INPUT` chain, which the kernel does not allow for that target. Each attempt failed and wrote an error to the container log (several MB per day). The rule is gone; the existing `OUTPUT` rule already clamps both directions.

### Changed

- CI uses the Node 24 releases of the GitHub actions (`checkout`, `setup-node`, `setup-java`, `upload-artifact`, Docker build actions, `setup-gradle` v5).
- Compose: `proxora-wireguard` now uses `depends_on` with `restart: true`, so `docker compose restart proxora` (or a recreate through Compose) restarts the WireGuard sidecar in the same step. The updater watchdog stays as a fallback for plain `docker restart proxora`.
- Self-update cleanup only removes dangling images and old Proxora tags. Unused images from other stacks on the same Docker host are kept; a full `docker image prune -a` only runs as a last resort when less than 2 GB disk space is free.

## [2.7.6] – 2026-12-04

### Changed

- Host updates (System → Updates and the dashboard): once `pveupgrade` has finished and opened its shell, Proxora types `apt autoremove -y` so old kernels and orphaned packages are removed. It is only sent after the "starting shell" line, never into a dist-upgrade prompt.

### Fixed

- WireGuard federation dropped after the Proxora container was recreated or restarted on its own (for example a manual `docker compose up -d proxora`). The WireGuard sidecar stayed in the old, dead network namespace, so there was no handshake and peers such as other Proxora instances were unreachable. The updater container now checks every 30 s whether `proxora-wireguard` still shares the network of the current Proxora container and recreates only the sidecar if it does not. It skips this while an update is running.
- Updater: the watcher reloads itself when `scripts/update-watcher.sh` changed after an update. Before, it kept running the old script until the container was restarted.

## [2.7.5] – 2026-11-26

### Added

- Download clients: Linux tile with the AppImage (plus the `chmod +x` command), `.deb` and `.rpm`. The tile for the device you are on comes first and is marked "This device"; file sizes are shown and commands have a copy button (also on plain-HTTP installs).
- Desktop (Linux): `.deb`/`.rpm` installs can update themselves. CI now signs both packages and adds them to the updater manifest (`linux-x86_64-deb`, `linux-x86_64-rpm`). The start check only reports a new version; **Check for updates…** installs it (admin password). Without a matching package the app says where to download it instead of failing on the AppImage.
- Desktop (macOS): **Hide**, **Hide Others**, **Show All** and a **Window** menu. An `Info.plist` allows plain-HTTP servers in the web view and explains the local network permission prompt.

### Changed

- Download clients: all downloads (including the Android APK) stream through Proxora with a 30 s connect timeout. GitHub lookups time out after 10 s, are shared between requests, and failed lookups are retried after 30 s, so a slow GitHub no longer stalls the page. The card then says that GitHub is not answering and retries, instead of claiming a file is missing.
- macOS install script: verifies the SHA-256 of the app archive, quits a running Proxora before replacing it, installs the app owned by you (so the in-app updater needs no password) and falls back to `~/Applications` without admin rights. It only presets the server of the instance it was downloaded from, never overwrites a configured server, accepts `--tag 2.7.5` without the `v`, has `--help` and explains failed downloads (build still running, GitHub unreachable, TLS problem).
- Download clients (Windows): the hint explains the SmartScreen warning ("More info" → "Run anyway").
- Desktop setup screen: shows "Connecting to …", gives up after 15 s with a hint, and explains certificate and connection errors for each OS. On macOS, **Allow insecure TLS** is hidden (the system WebView cannot skip certificate errors) and a Keychain "Always Trust" note is shown instead. On Windows, changing the option restarts the app once to apply it.
- CI: the production build (also inside the Docker image) is retried up to four times with a clean `.next` each time. Under Turbopack, next/font/google sometimes fails to resolve a font file at random, and the cached failure used to repeat on every retry (2.7.3 stayed a draft because of it).
- CI: a manual run (**Run workflow**) now builds the Windows client too, like macOS, so both can be checked before a release is tagged. Manual runs keep the packages as workflow artifacts only (no updater signatures, no release upload).

### Fixed

- Desktop (macOS, Linux): **Change server…** opened the Windows-only setup address and ended on an error page.
- Desktop (macOS): a saved server that does not load no longer leaves a blank or silently unchanged window. The server opens once the setup screen has loaded, and the setup screen reports the timeout.
- Desktop (Linux): **Allow insecure TLS** works now (WebKit TLS policy) instead of reloading the failing page in a loop. Certificate and connection errors return to the setup screen with a message instead of the raw WebKit error page.
- Desktop (Windows): **Allow insecure TLS** no longer drops WebView2's default browser arguments, and the setting is no longer passed on to programs started from the app.
- Desktop: the user agent names the real OS (it always said Linux), so the Download clients card recognizes the device.
- Desktop: removed the unused `glib` dependency.

## [2.7.4] – 2026-11-23

### Added

- Desktop: macOS client (universal build for Apple Silicon and Intel, `.dmg` and `.app.tar.gz`), built in CI on tagged releases and included in the in-app updater manifest. The app is ad-hoc signed, not notarized.
- Desktop (macOS): Edit menu so Cmd+C / Cmd+V / Cmd+A work in the app.
- Proxora page: new "Download clients" card with the Windows installer (`.exe`, plus `.msi`), a macOS install script with step-by-step instructions (manual `.dmg` install as fallback) and the Android APK. Downloads are proxied through Proxora from the latest GitHub release.

## [2.7.3] – 2026-11-20

### Changed

- Create forms: the suggested VMID is now the next free ID **above** the highest used VMID across all local hosts (e.g. 243–251 used → 252), instead of the next free ID below it (which gave 242). IDs whose implied static IP is already taken are still skipped.

### Fixed

- Create forms: with static IP, the Proxmox host's own IP (from its API URL) counts as taken, so a guest is never suggested or allowed to take the host's address (e.g. VMID 253 → 192.168.178.253).

## [2.7.2] – 2026-11-19

### Fixed

- Updates: the badge next to "Updates" in the navigation no longer keeps showing a count after all host updates were installed. Loading the live package list now writes the current count back, and the Updates page refreshes the badge once the list is loaded.
- Updates: checking a single node no longer stores that node's count as the total for the whole host.

## [2.7.1] – 2026-11-14

### Fixed

- Backups: running a backup job no longer fails with "can't use storage 'local' for backups". Proxora now passes the job's storage, mode, compression, retention and other vzdump options when starting it, since `job-id` alone does not load the job config. Pool-based jobs run against their pool instead of all guests.

## [2.7.0] – 2026-11-14

### Added

- Storage: add datacenter storages from the Storage page (Directory, NFS, SMB/CIFS, Proxmox Backup Server, LVM, LVM-Thin, ZFS), with per-type content, node restriction, shared / thin-provisioning / enabled toggles and inline ID validation.
- Storage scan: discover NFS exports, SMB shares, PBS datastores, LVM volume groups, thin pools and ZFS pools from a chosen node and pick them instead of typing.
- New permission `storage.config` ("Add storage"); granted to Super Admin and Administrator, not to Operator / Viewer, guest-scoped users or host shares by default. Storage creation is audit-logged (success and failure, never passwords).

### Security

- Federation: Proxmox `/nodes/*/scan/*` and datacenter `/storage` writes now require `storage.config` instead of falling through to view access.
- Proxmox connection errors no longer log query strings (scan credentials).

### Fixed

- Backup dialog selects used hard-coded colours/radius and looked off on the Atelier theme.

## [2.6.1] – 2026-11-12

### Added

- Community Scripts: sort tabs (by category, popular, newest, updated, least installed, name), type chips with counts (container, VM, addon, PVE tool, TurnKey), ARM / Testing / OIDC filters and a "Clear all" reset. The chosen sort is remembered.
- Script cards show 30-day install counts plus "New" and "Testing" badges; "By category" groups cards under category headings.

### Changed

- The catalog now carries creation/update dates, ARM support, testing status and OIDC hints; install counts are read best-effort from community-scripts.org (popularity sorting hides itself when unavailable). Old disk caches are refreshed automatically.
- Filtering and sorting run client-side on the cached catalog; the kind dropdown was replaced by chips.

## [2.6.0] – 2026-11-10

### Added

- Dashboard fleet summary (hosts online, guests running, total CPU/RAM/storage, pending host updates) and a proper first-run empty state.

### Changed

- Transparent brand marks (no black tile behind logo/icon); compact sidebar footer so the full navigation fits on 900 px screens.
- Theme-aware overlays and radii (`bg-foreground/…`, `--ui-radius`) so Atelier/Harbor/Brutal render tracks, inputs and corners correctly.
- Self-update status line is localized; VM/container lists say "no VMs" / "no containers" instead of a mixed message.
- Accessibility: nav `aria-current`, labelled menu/logout/overlay buttons, `aria-sort` on the table header, `role="alert"` on login errors.
- Vitest uses Vite's native tsconfig paths (dropped `vite-tsconfig-paths`); ESLint ignores Tauri/Android build output.

### Fixed

- Editing a host without sending `allowInsecureTls` no longer silently resets it to `false`.
- Console/VNC/upload WebSockets: malformed cookies and early client resets no longer crash the server; unhandled rejections are logged.
- Changing a host URL or TLS mode now requires `hosts.credentials` (stored secret would follow the new URL).
- Webhook SSRF guard handles bracketed IPv6 / IPv4-mapped loopback and no longer follows redirects; `fc…`/`fd…` hostnames are no longer misread as IPv6.
- `safeNextPath` rejects control characters (`/\t/evil.com`).
- Community Scripts logo proxy sends `nosniff` and a sandboxing CSP.

### Security

- Users/roles: actors can only grant roles and permissions they hold themselves; only super-admins can change super-admin accounts; the last active super-admin cannot be disabled or demoted, and users cannot disable themselves.
- Guest-scoped users: backup run/restore/delete, orphan cleanup, storage-content delete and host task list/log/status/cancel are limited to their allowed guests.
- Federation proxy rejects non-canonical paths (encoded dot-segments, `%`, `\`, `?`, `#`) before permission classification, on HTTP and WebSocket.
- Guest SFTP only connects to the guest's own reported addresses and pins SSH host keys on first use.
- Console/VNC WebSockets check `Origin` and drop upstream sockets when the browser left during setup.
- TOTP login step is rate-limited per account; forwarded client-IP headers are only trusted with `TRUST_PROXY=true` (set it when Proxora runs behind your own reverse proxy).

## [2.5.4] – 2026-11-10

### Fixed

- Desktop recovers from unreachable-server WebView error pages (invalid Origin broke IPC): auto-return to setup, `proxora-desktop://` action fallback, and native Proxora menu on Windows/Linux.

## [2.5.3] – 2026-11-10

### Fixed

- Desktop titlebar ACL: allow `check_for_updates`, `clear_server` and window commands on remote Proxora URLs (fixes “Command … not allowed by ACL”).

## [2.5.2] – 2026-11-10

### Fixed

- Desktop titlebar “Check for updates” now shows status on remote UI (previously silent even when up to date / errors).

## [2.5.1] – 2026-11-10

### Fixed

- Desktop titlebar min/max/close/drag now work on remote Proxora URLs (remote IPC capability + `desktop_*` window commands).

## [2.5.0] – 2026-11-10

### Added

- Desktop client custom title bar (drag, minimize, maximize, close, app menu) with OS window decorations disabled.

### Removed

- Native Rust/egui desktop client (`native/`) and its CI workflow `native-client.yml` (including related `native-v*` releases).

## [2.4.18] – 2026-11-09

### Added

- Community Scripts details show port/flags, docs/project/source links, copyable install command, stale-cache hint, and clearer install toasts.
- Persistent Community Scripts catalog cache under `/var/lib/proxora` (survives restarts / upstream outages).
- Android banner when the WebView shell is missing `openExternal` (update APK for working external links).
- Desktop shell identifies as `ProxoraDesktop/<version>` and injects `window.ProxoraDesktop.openExternal`.

### Fixed

- External https opening prefers native bridges, then shell-intercepted navigation.

## [2.4.17] – 2026-11-09

### Fixed

- Community Scripts „Website öffnen“ uses main-frame navigation in Android/Desktop shells so the system browser actually opens (window.open was a no-op there).

## [2.4.16] – 2026-11-09

### Fixed

- Community Scripts „Website öffnen“ opens the system browser on Android (JS bridge + no blank WebView popup) and uses a real link click on desktop.

## [2.4.15] – 2026-11-09

### Fixed

- Community Scripts Details dialog finally ships in the live image (2.4.13/2.4.14 CI/image builds were blocked).
- Docker image build aborts unless `.next/BUILD_ID` exists; build context ignores desktop/Android artifacts.
- CI production build retries once when `next/font` Google downloads flake under Turbopack.

## [2.4.14] – 2026-11-09

### Fixed

- Attempted webpack production build + Docker context ignores (superseded by 2.4.15; webpack breaks `@novnc/novnc` top-level await).

## [2.4.13] – 2026-11-09

### Fixed

- Community Scripts Details opens an in-app dialog (no blank external WebView); Android opens foreign https links in the system browser.

## [2.4.12] – 2026-11-09

### Fixed

- Community Scripts: logos load via a Proxora proxy (avoids jsdelivr rate-limits), list is paginated, and the Details link is a real external anchor again.

## [2.4.11] – 2026-11-09

### Added

- Community Scripts browser (`/community-scripts`): catalog from community-scripts.org with search/filters and one-click install via the Proxmox host console.

## [2.4.10] – 2026-11-08

### Fixed

- VGA console keyboard: new VMs default to QEMU `keyboard=de`, Windows profile sets German layout, and the console toolbar / hardware config can change the layout (restart VM to fully apply).

## [2.4.9] – 2026-11-08

### Added

- Discord/notification topics for failed Proxora self-updates and unreachable WireGuard Proxora peers (server-side probe every ~2 minutes).
- Postgres dump→restore smoke script (`scripts/postgres-backup-smoke.sh`).
- Android: native GitHub APK update check from the quick-actions menu, app version on the setup screen, and insecure-TLS bypass scoped to the configured server host.

### Changed

- Docker image drops `.next/cache`, source maps, TypeScript, and unused musl/native packages after build; removes unused `@xterm/addon-web-links`.
- Desktop updater smoke also HEAD-checks platform download URLs and counts `.sig` assets.

## [2.4.8] – 2026-11-08

### Added

- Self-update shows real pull progress (MiB downloaded) instead of a fake 32→74% creep.
- WireGuard runs a light background peer probe about every two minutes while colleagues are configured.
- CI keeps GitHub Releases in draft until the GHCR image is pullable, then publishes; desktop updater smoke checks `latest.json`.

### Changed

- Docker image reuses pruned production `node_modules` from the builder (no second `npm ci`) and strips docs/tests from dependencies to shrink pulls.
- Self-update keeps the install disk small: 2G free threshold after pruning old Proxora tags, skip WireGuard rebuild when the sidecar image already exists.

## [2.4.7] – 2026-11-08

### Added

- Self-update waits until the GHCR image for the target tag exists (“Image still building…”) instead of failing mid-pull.
- WireGuard peer cards show online / “offline since …”, and colleague pairing can generate/copy a shared secret in one click.

### Fixed

- Self-update cleanup now removes previous `ghcr.io/marcelruh/proxora` tags (not only dangling layers) before/after apply.
- Android `versionName` / `versionCode` stay in sync with the Proxora release via `bump-version.mjs`.

## [2.4.6] – 2026-11-08

### Fixed

- Self-update: treat Compose “manifest unknown” as a real pull failure (Compose can exit 0), pin `PROXORA_VERSION` in `.env` only after the GHCR image exists, and mark aborted runs as errors instead of leaving a stuck mid-progress bar.

## [2.4.5] – 2026-11-08

### Fixed

- Self-update progress no longer jumps to ~94% from a leftover compose “Healthy” log while the image pull is still running, and the pull phase keeps a live heartbeat instead of freezing at 74%.

## [2.4.4] – 2026-11-08

### Added

- WireGuard diagnostics: actionable hints (handshake, AllowedIPs, peer-sync, HTTP, version skew) and auto-expand AllowedIPs when a colleague IP is missing.
- Desktop auto-update via signed Tauri updater (`latest.json` on GitHub Releases) plus a setup/menu check and a warning when an old `%LOCALAPPDATA%\\Proxora` install is still present.

## [2.4.3] – 2026-11-08

### Fixed

- Quiet expected Proxmox noise: missing CPU sensor API (501) and “guest agent not running” log at debug, not warn.
- Hosts without a temperature API show “no sensors” instead of a failed temperature read.

## [2.4.2] – 2026-11-08

### Fixed

- Self-update: image pull / build / compose up time out with a clear error instead of hanging forever.
- Self-update progress only reads log output from the current phase, so stale “Container Started” lines no longer jump the bar to 90% while a pull is still running.

## [2.4.1] – 2026-11-08

### Fixed

- Desktop Windows NSIS installer installs per-machine into Program Files instead of `%LOCALAPPDATA%\Proxora`.

## [2.4.0] – 2026-11-08

### Added

- Desktop client (`desktop/`): Rust / Tauri 2 WebView shell with setup URL, optional insecure TLS, Reload / Change server menu — same feature surface as the Android client.
- CI builds Linux AppImage/deb/rpm (and Windows MSI/NSIS on tags) and uploads them to GitHub releases.

## [2.3.6] – 2026-11-08

### Fixed

- Self-update: build the WireGuard sidecar before `compose up --no-build`, so a missing `proxora-proxora-wireguard` image no longer leaves Proxora stuck in `Created` (Bad Gateway).

## [2.3.5] – 2026-11-08

### Added

- WireGuard diagnostics in the UI: tunnel status, handshakes, apply log, peer-sync errors, optional HTTP probe.

## [2.3.4] – 2026-11-07

### Fixed

- Windows VM create: pin `pc-q35-9.2` (instead of host-default 11.x), put VirtIO ISO on `sata1`, and run a longer server-side Space nudge after start so the UEFI "Press any key to boot from CD" prompt is actually cleared.

## [2.3.3] – 2026-11-06

### Fixed

- Self-update/CI: `package-lock.json` was corrupted by naive version sed replaces (`why-is-node-running@2.3.2` does not exist), so 2.3.1/2.3.2 images never built. Lockfile restored; bump only the app version fields.

## [2.3.2] – 2026-11-06

### Fixed

- New VMs with an install ISO boot from `ide2` first and omit NIC from the boot order, so a missed Windows "Press any key" prompt no longer falls through to PXE.
- After Windows VM create+start, Proxora sends Space/Enter automatically to clear the UEFI CD boot prompt.

## [2.3.1] – 2026-11-06

### Added

- VirtIO recommendation is resolved live from the Fedora archive (newest build that is not known-bad, e.g. skips 0.1.285). Templates and VM create use that version for download/update.

## [2.3.0] – 2026-11-06

### Added

- VirtIO Windows drivers (0.1.271) in the ISO catalog and a one-click download on VM create when a Windows ISO is selected and no usable VirtIO ISO is present.

## [2.2.28] – 2026-11-06

### Fixed

- Proxmox tasks with `WARNINGS: N` (e.g. VirtIO ISO notice on Windows VM create) are treated as success instead of failure.
- Windows create prefers a VirtIO ISO other than known-bad 0.1.285 when a safer version is available.

## [2.2.27] – 2026-11-06

### Changed

- VM create no longer asks for IPv4 / Cloud-Init IP. Bridge stays; guest IP is configured inside the VM (LXC create unchanged).

## [2.2.26] – 2026-10-25

### Fixed

- Self-update no longer stays on 2.2.24 after installing 2.2.25: `APP_VERSION` was left behind package.json, so the UI kept offering the same update. Version sync is covered by a unit test.

## [2.2.25] – 2026-10-25

### Added

- Backups page: cleanup button deletes orphan archives whose VM/LXC no longer exists (shown as "—" / "verwaist", not filename underscores).

### Known issue

- Image reported `APP_VERSION` 2.2.24; fixed in 2.2.26.

## [2.2.24] – 2026-10-25

### Fixed

- Remove obsolete silent host-update Job history from the Updates page. Leftover FAILED rows from the old API upgrade path are pruned so stale errors no longer linger.

## [2.2.23] – 2026-10-25

### Fixed

- Host updates UI no longer crashes with "r.map is not a function" when the dashboard upgrade cache and the Updates page share a react-query prefix. List and detail queries use separate keys; package arrays are normalized defensively.

## [2.2.22] – 2026-10-25

### Fixed

- ZFS list scans online nodes with limited concurrency. Templates load one host at a time. Dashboard CPU-temp probes are capped. Storage content and guest file lists use windowing/caps. User scope guest inventory fetches lazily with concurrency limits.

## [2.2.21] – 2026-10-25

### Fixed

- Dashboard and guest IP hydration fan out hosts with limited concurrency instead of unbounded Promise.all.
- Host probes, search, backups page, ZFS detail reads, and backup-task watches use concurrency caps; backup watch runs every 3 minutes with a smaller task window.
- APT package lists are cached for two minutes; dashboard HostUpgrade loads details only when the upgrade dialog opens. Empty guest-IP results stay cached for five minutes. Suite embed lookups cache for one minute.

## [2.2.20] – 2026-10-13

### Fixed

- CPU temperature polling no longer opens a Proxmox node Shell (termproxy) on every dashboard refresh. UI requests only fill an empty cache; the background watch refreshes about every five minutes.

## [2.2.19] – 2026-10-09

### Fixed

- Action menus (Mehr) render in a body portal so they are no longer clipped by panel overflow or stacked under the next table/card.

## [2.2.18] – 2026-10-09

### Fixed

- Self-update sets the in-process apply lock before any await, so parallel apply requests cannot clear progress twice.
- Suite proxy caps rewrite bodies without Content-Length and skips inert JS/CSS rewrites.
- APT refresh only runs on local online hosts; overlap skips still reschedule.
- Host detail probes CPU temperature while sensors report reading; cpu-temp watch scans nodes with limited concurrency.
- Disk watch uses guest-agent/cache for VMs (not cluster disk %), rotates the agent cap, and skips peer/error hosts.
- Idle self-update status no longer keeps stale progress banners.

## [2.2.17] – 2026-10-09

### Fixed

- Host detail no longer waits on CPU temperature shell reads; it shows the cache and refreshes in the background. Failed or empty sensor reads stay cached for five minutes.
- Disk watch reuses guest-agent disk cache, caps agent scans, and uses lower concurrency.
- Suite proxy rejects oversized rewrite bodies from Content-Length before buffering them. Tasks, storage, updates, and audit keep their lists when a poll fails.

## [2.2.16] – 2026-10-09

### Fixed

- Tasks, updates, and storage no longer hit every host and node at once. Polling while tasks run is slower (8s), and inventory caches last a minute so guest lists refresh less often against Proxmox.
- Creating a guest with a static IP caps config lookups and scans hosts with limited concurrency.
- The mobile guest list uses the same windowing as the desktop table once there are many rows.

## [2.2.15] – 2026-10-09

### Fixed

- Dashboard, hosts, VMs, containers, and guest detail keep their data when a poll fails and show a soft retry banner instead of wiping the page.
- Guest power actions track busy rows per guest (no cross-clear race) and stay disabled while a start/shutdown/reboot/stop is pending.
- Host “Test” and maintenance “End” block double clicks. Network errors use the localized message. Empty VM/CT/storage sections on a host show a short empty state.

## [2.2.14] – 2026-10-09

### Fixed

- Self-update no longer clears a live lock, so two updates cannot run at once. The watcher keeps the busy flag until the apply lock is gone and only drops the request after the updater starts. An explicit release pin from the UI wins over “latest”.
- Ora-Stack embeds need inventory or settings view rights. The image proxy blocks IPv6 link-local and IPv4-mapped loopback/metadata addresses and checks DNS before fetch. Large unrewritable responses return 502 instead of broken HTML. “Open in new tab” stays on the Proxora path.
- The VM console no longer writes `tablet` or `serial0`. Missing serial is a clear error. Termproxy handshakes time out like VNC. Invalid kind/vmid is rejected early.
- Login rate limits prefer `X-Real-IP` / the rightmost forwarded hop and also limit by username. Disabling a user ends their sessions immediately.
- The sidebar shortcut and mobile drawer close without effect-driven setState churn.

## [2.2.13] – 2026-10-05

### Fixed

- The LXC console no longer opens a second output pane when APT or SSH runs. The terminal is the only view.

## [2.2.12] – 2026-10-05

### Fixed

- The sidebar no longer shows a second update progress bar. The bar at the top is the only one.
- HTTP images inside an embedded app, such as Dockora icons, load through Proxora so the browser does not block them on an HTTPS page.

## [2.2.11] – 2026-10-05

### Changed

- The dashboard lists your own hosts and shared hosts in separate sections. Shared hosts from more than one colleague are grouped by name.

## [2.2.10] – 2026-10-05

### Fixed

- Embedded Ora-Stack apps can load images from other sites again, such as Dockora app icons. Scripts in the frame still cannot call the Proxora API.

## [2.2.9] – 2026-10-05

### Fixed

- The Proxora page no longer repeats the update progress bar. The bar at the top of every page is the only one.

## [2.2.8] – 2026-10-05

### Fixed

- An embedded Ora-Stack app can no longer call the Proxora API. Its browser policy only allows its own path. HTTPS apps are checked against their certificate unless Settings explicitly allows a self-signed one. The proxy sends the real host, and WebSocket connections use the app's own origin.
- Reloading Proxora during an update still finishes on the new version instead of leaving the progress bar up.
- A Proxora update reattaches WireGuard to the new container network, so the tunnel comes back with the app.

## [2.2.7] – 2026-10-05

### Fixed

- No container image was published. The same fixes shipped in 2.2.8.

## [2.2.6] – 2026-10-05

### Changed

- Ora-Stack apps sit in their own navigation section, ORA.

## [2.2.5] – 2026-10-05

### Fixed

- Embedded Ora-Stack pages load their scripts from a fresh address, so an older cached file cannot send API calls to the wrong path.

## [2.2.4] – 2026-10-05

### Changed

- Ora-Stack apps open through Proxora. The address in Settings stays the internal URL. Proxora fetches Dockora, Sambora and later apps itself, so the browser does not need a public name, a trusted certificate, or permission to be embedded.

## [2.2.3] – 2026-10-05

### Changed

- A Proxora update shows a progress bar and the current step on every page. The bar keeps moving while the image downloads, and it stays up while the page is briefly unreachable.

## [2.2.2] – 2026-10-05

### Changed

- Ora-Stack embeds are a list of name and address. Further apps do not need their own page. Saved Dockora and Sambora addresses stay.

## [2.2.1] – 2026-10-05

### Added

- Dockora and Sambora can be embedded from Settings. An empty address hides that entry. Each one opens in the page, with a link to a new tab.

### Changed

- The Proxmox upgrade console stays on the host card. It no longer opens a second window.

## [2.2.0] – 2026-10-05

### Fixed

- A failed temperature read says the temperature could not be read. “No sensors” stays the case where the query finished and found none.
- While one node already has a temperature, a slower node keeps being read instead of waiting for the next poll.
- Connection, timeout, login, permission, and certificate errors from a host are shown in the UI language.

### Changed

- Cluster status, audit results, update jobs, and user accounts use the UI language.
- The package list names how many packages were left out.
- An offline node no longer repeats its raw status in the heading. The console picker uses the same words.
- The sidebar no longer says GitHub. On a phone, an available Proxora update appears in the header.

## [2.1.17] – 2026-10-05

### Fixed

- An offline node no longer shows utilization bars or “No sensors”. It shows the same unreachable line as the dashboard.
- A failed package list keeps a link to that host’s updates and a retry.
- A finished temperature read with no sensor stays “No sensors”. It no longer flips back to “Reading sensors” on the next poll.

### Changed

- Host temperature is a sentence under the three bars, with the hottest node and the alert threshold.
- Checking updates on a filtered page checks only that host, and the button names it. Upgrade buttons appear only when a node has packages.
- On a host, Terminal stays the primary action. Updates, backups, reboot, and shutdown sit under More.
- A Proxora update is the sidebar version link. The dashboard shows a progress line only while an update is running.

## [2.1.16] – 2026-10-02

### Fixed

- Host CPU temperature stays on screen while the next reading is in progress. A failed read no longer replaces the last value with a dash.

## [2.1.15] – 2026-10-02

### Added

- The dashboard shows CPU, memory, disk, and temperature for every host.
- A host with Proxmox packages can be upgraded from the dashboard. The upgrade opens its own console.
- A notice appears when a newer Proxora release is available.

### Changed

- Stopped VMs and containers are no longer listed on the dashboard.

## [2.1.14] – 2026-10-02

### Added

- Host CPU temperature is read from the node when Proxmox has no sensor API. Dashboard cards and the host page show degrees Celsius. Nothing is invented when no sensor can be read.

### Fixed

- Deleting a guest no longer treats the next Proxmox task as already finished. The dialog stays open until shutdown, stop, and delete have each completed.
- The server rejects a delete unless the request repeats the VMID. Typing it in the dialog is no longer only a browser check.
- A failed shutdown or hard stop clears the in-row status immediately.

### Changed

- Guest rows show Start and Console. Shutdown, reboot, hard stop, snapshot, files, and delete sit in More.
- The guest page uses that same row. Power verbs in German are Starten, Herunterfahren, Neu starten, and Hart aus.
- The dashboard leads with hosts that are not online and guests that are not running.
- Navigation is grouped into Operate, Data, and System. Theme choices stay in Appearance.

## [2.1.13] – 2026-10-02

### Fixed

- Restore no longer starts with “replace” checked. The target VMID stays tied to the selected backup, and the warning sits on the path that overwrites a guest.
- Shutdown, reboot, hard stop, and snapshots ask before they run. The confirm dialog stays open until the request finishes.
- LXC apt and SSH commands run only at a shell prompt. Their output sits above the terminal instead of covering it.
- A restore that is still running is remembered across a Proxora restart. Failed restore jobs are dropped instead of staying forever.
- The health check reports the database. It returns 503 when Postgres is unreachable.

### Changed

- The standard theme is quieter: no floating orbs, flat titles, and shorter page headings.
- Guest actions are grouped, and the table has a separate hard-stop control.
- Buttons, dialogs, and the mobile sidebar use a short motion. The command palette stays instant.

## [2.1.12] – 2026-10-02

### Fixed

- Editing a backup job keeps the new “keep last” count. Proxmox often returns that value as an object, which Proxora treated as unset and showed 7 again.

## [2.1.11] – 2026-09-24

### Fixed

- LXC SSH toggle no longer calls `systemctl reload ssh`. A fresh Debian container reports that job as failed even after a valid config change. A running sshd gets SIGHUP directly.

## [2.1.10] – 2026-09-24

### Fixed

- LXC SSH toggle creates `/run/sshd` before `sshd -t`, so a fresh container no longer prints `Missing privilege separation directory`.

## [2.1.9] – 2026-09-24

### Fixed

- LXC SSH button switches as soon as you turn root login on or off. The shell echo of the probe command no longer keeps the old label until a reload.

## [2.1.8] – 2026-09-24

### Fixed

- LXC SSH toggle no longer fails when `ssh.service` is inactive (Debian socket activation). It checks `sshd -t` and reloads only a running service.
- The button reads `PermitRootLogin yes` from the container and shows Einschalten or Ausschalten from that, not from a remembered click.

## [2.1.7] – 2026-09-24

### Added

- LXC console toggles SSH root login: `Port 22` and `PermitRootLogin yes`, or back to the Debian defaults. The button label switches between Einschalten and Ausschalten.

## [2.1.6] – 2026-09-24

### Added

- LXC console has an APT button that types `apt update && apt upgrade -y && apt autoremove -y` into the open shell.

## [2.1.5] – 2026-09-24

### Added

- Host page shows node CPU temperature when Proxmox sensors or `lm-sensors` (`thermalstate`) provide a reading.
- CPU temperature alerts (default 85 °C, clear below 75 °C) with notification topic **CPU zu heiß**.

## [2.1.4] – 2026-09-24

### Changed

- Updates pull `ghcr.io/marcelruh/proxora` instead of compiling on the host. Local build remains the fallback (`PROXORA_BUILD=1`).

### Fixed

- Backup restore keeps running on the server after you confirm, even if the phone sleeps.
- Console back on the old Android app returns to the guest (the page plants a history entry; Schließen stays in the server UI).
- Android CI no longer installs the removed SDK package `tools`, so the signed APK is uploaded to the GitHub release again.

## [2.1.3] – 2026-09-20

### Added

- wget installer installs Docker Engine + Compose V2 when missing (`get.docker.com`, Distro-Pakete as fallback).
- Guest console and files pages have a **Schließen** button (Android has no popup chrome).

### Changed

- wget installer: `.env` is `chmod 600`, missing self-update keys are filled in, curl works without wget, low disk / PVE / firewall get a hint.

### Fixed

- Android back from an in-place console/files page returns to the guest instead of trapping you there.
- Backup restore no longer holds one HTTP request for the whole guest shutdown (WebView `Failed to fetch`).

## [2.1.2] – 2026-09-11

### Fixed

- Guest **Einspielen** lists that VM/CT’s backups so you can choose which file to restore, not only the newest.

## [2.1.1] – 2026-09-11

### Fixed

- Docker/`next build` no longer fails on `app/favicon.ico` (`The PNG is not in RGBA format`).

## [2.1.0] – 2026-09-11

### Added

- Anonymous GitHub usage counters: wget installs and weekly live pings hit the `stats` prerelease so install/active counts show on the repo. Opt out with `PROXORA_TELEMETRY=0`.

### Changed

- Web, favicon, Discord avatar, README, and Android launcher use the new hex/P mark and full Proxora lockup.

## [2.0.14] – 2026-09-09

### Removed

- LXC detail pages no longer toggle root SSH (`PermitRootLogin`). Guest-file SSH/SFTP is unchanged.

### Fixed

- Choosing a host on create no longer freezes client navigation (Templates and other sidebar links open without a reload).
- Switching hosts on create no longer keeps the previous host’s storage, templates, or next ID.
- Static-IP create now uses the IP-aware next VMID instead of blocking on a colliding autofill address.
- Cluster create loads storage, bridges, and templates for the selected node.
- Peer hosts with only LXC or only VM create rights no longer appear on the wrong create page.
- Guest start/stop/reboot failures show an error toast.
- Snapshot restore and delete ask for confirmation first.

### Fixed

- LXC SSH toggle parses each `/etc/ssh/sshd_config` line: uncommented `PermitRootLogin` shows **SSH ausschalten**, `#PermitRootLogin` shows **SSH einschalten**.

## [2.0.12] – 2026-09-09

### Changed

- LXC SSH toggle reads and writes `/etc/ssh/sshd_config`: uncommented `PermitRootLogin yes` shows **SSH ausschalten**, otherwise **SSH einschalten**.

## [2.0.11] – 2026-09-09

### Fixed

- LXC root-SSH status now uses `sshd -T`, all `sshd_config.d` drop-ins, and the OpenSSH default (`prohibit-password`). Containers that already allow root SSH no longer show **Root-SSH on**.

## [2.0.10] – 2026-09-09

### Changed

- LXC detail pages use one root-SSH button that shows **off** when SSH is on, and **on** when it is off.

## [2.0.9] – 2026-09-09

### Fixed

- LXC root-SSH buttons no longer stay on “Loading…”. Status is read in the background; enable/disable writes `PermitRootLogin` and restarts sshd.

## [2.0.8] – 2026-09-09

### Added

- LXC detail pages can enable or disable SSH login for root (`PermitRootLogin`) through the container console, even when guest SSH is already off.

## [2.0.7] – 2026-09-09

### Fixed

- Task progress no longer shows Proxmox’s empty-log placeholder `no content` while the log file is still empty.

## [2.0.6] – 2026-09-09

### Added

- Create, delete, clone, and migrate dialogs stream the live Proxmox task log (same as backup/ISO). Create returns the UPID immediately; start-after is a second polled task. Delete shows shutdown, optional force-stop, then delete.

### Fixed

- Switching from the create task to start (or shutdown to delete) no longer treats the previous UPID as finished.
- The create submit button stays disabled while Proxmox is still running.

## [2.0.5] – 2026-09-09

### Fixed

- After creating a container or VM the progress dialog actually closes and the app opens the new guest page (2.0.4 left the “Done” dialog open).

## [2.0.4] – 2026-09-09

### Changed

- Actions blocked by a share level (e.g. view-only) or a missing role permission stay visible but disabled, with a tooltip explaining why.

### Fixed

- Creating a container or VM closes the progress dialog when the task finishes and opens the new guest page.

## [2.0.3] – 2026-09-08

### Fixed

- Saving a backup job with selected weekdays no longer sends `delete=starttime` (Proxmox rejects that). Jobs use only `schedule`; leftover `starttime` from 2.0.1/2.0.2 is replaced.

## [2.0.2] – 2026-09-08

### Changed

- Backup jobs use a Proxmox-style schedule (weekdays + time) and a guest picker. Saving requires at least one VM/CT unless “all guests” is set.

### Fixed

- Running a backup job no longer fails with `vmid: property is missing` (vzdump now gets `vmid` or `all=1`).

## [2.0.1] – 2026-09-08

### Fixed

- Creating a backup job with a clock time (`03:00`) no longer sends both `starttime` and `schedule` to Proxmox.

## [2.0.0] – 2026-09-07

GitHub releases before **v2.0.0** were removed. This is the current download line (web + Android APK). Older tags stay in git history but are not published as releases.

### Added

- Session list and per-device sign-out; TOTP recovery codes; SMTP notification channels.
- Guest HA (only when the Proxmox host is a cluster member), PCI/USB passthrough, guest firewall rules, SPICE `.vv` download, Cloud-Init editor.
- Cluster status (quorum, nodes, ZFS replication list) on clustered hosts; standalone hosts hide HA/migration/replication.
- Postgres dump download for admins; Android biometric lock, blob/data downloads, APK install after download, cookie Max-Age follows `SESSION_DAYS`.

### Changed

- Android release builds use R8; dead `/ws/push` Android push socket is gone.
- R8 keeps Tink/`javax.annotation` warnings from failing the signed APK build.
- In-app inbox and browser Web Push are gone. Events only go to configured Discord/SMTP/webhook channels.

### Not in 2.0

- Passkeys/WebAuthn, SSO/OIDC, Ceph/SDN UI, PBS prune, certificate pinning (LAN self-signed still uses the existing TLS toggle).

## [1.7.16] – 2026-09-07

### Added

- Android shows an in-app banner when a newer APK is on GitHub and downloads it from the instance.
- Inbox is per user (read state is no longer global) and visible in the app shell.
- Guest lists use cards on small screens; VGA console gets extra keys and an on-screen keyboard on the phone.

### Changed

- Android stores the session cookie in EncryptedSharedPreferences.
- Dialogs and the shell fit the phone viewport more tightly.

## [1.7.15] – 2026-09-07

### Changed

- Android no longer shows system notifications and no longer asks for ntfy. Inbox stays in the web UI (and browser Web Push / Discord if configured).

## [1.7.14] – 2026-09-07

### Changed

- Android background push no longer uses a persistent connection notification. Alerts use UnifiedPush (install ntfy once); the app itself stays off the battery when closed.

## [1.7.13] – 2026-09-07

### Changed

- Android keeps a background connection so inbox pushes still arrive after you leave the app. If a UnifiedPush distributor (e.g. ntfy) is installed, that is used instead of the persistent connection notification.

## [1.7.12] – 2026-09-07

### Changed

- Inbox alerts are pushed from the instance when an event happens (Web Push in the browser, WebSocket in the Android app). The app no longer polls `/api/inbox`.

## [1.7.11] – 2026-09-06

### Added

- Android shows system notifications for the same inbox events as Discord (host offline, backups, disks, peer updates, …). Polls while the app is running and every 15 minutes in the background. Tap opens the related page.

## [1.7.10] – 2026-09-06

### Fixed

- Android restores cookies before the first page load (no 800ms race) and writes the session with `commit()`.
- The last open page is restored after a cold start (not only the dashboard).
- Long-press reload from the app icon works even if the WebView has not loaded yet.
- The server URL field uses a proper URI keyboard.
- Unused `POST_NOTIFICATIONS` permission removed.

### Changed

- Error screen and server-setup use the same centered Material buttons as long-press actions.

## [1.7.9] – 2026-09-06

### Fixed

- Android keeps the login session after the app is closed. Session cookies are snapshotted and restored, and the server cookie now includes Max-Age so WebView does not drop them.
- Long-press actions on Android are two centered buttons (Reload / Change server) instead of a text list.

## [1.7.8] – 2026-09-06

### Fixed

- Android keeps the login session across app restarts. Cookies are only cleared when you change the server URL.
- Android shows a Proxora error screen (retry / change server) when the instance is unreachable, instead of the Chromium error page.
- Guest file downloads that use `blob:` URLs now save into Downloads on Android.

### Changed

- Release APKs are signed with a dedicated upload key instead of the debug keystore.

## [1.7.7] – 2026-09-06

### Changed

- The Android server-URL screen uses the same status-bar spacing as the main view.

## [1.7.6] – 2026-09-06

### Fixed

- Android WebView no longer draws under the system status bar (clock and battery stay clear).

## [1.7.5] – 2026-09-06

### Changed

- Android keeps the system status bar (clock, battery) and insets the WebView below it. No Proxora title bar.

## [1.7.4] – 2026-09-06

### Changed

- Android no longer uses pull-to-refresh. Reload is long-press (in the app or on the icon).

## [1.7.3] – 2026-09-06

### Changed

- Android: long-press the app icon for **Reload** as well as change server. Same two actions appear on a long-press in the app.

## [1.7.2] – 2026-09-06

### Changed

- Android client is fullscreen (no top app bar or status bar). Pull down at the top of a page to reload; long-press the app icon to change the server URL.

## [1.7.1] – 2026-09-06

### Changed

- A WireGuard colleague who self-updates Proxora no longer looks like their hosts went offline. Peers get an update notice (inbox + Discord) and shared hosts stay in maintenance until the instance is back.
- Android launcher icon matches the web hexagon mark.

## [1.7.0] – 2026-09-06

### Added

- Official Android app (`android/`): WebView client against your Proxora URL with login, consoles, guest files (upload/download), and the rest of the UI.
- Consoles and the file explorer open in the same view on Android and small screens (no desktop popups).

## [1.6.1] – 2026-09-06

### Fixed

- Per-guest rights now apply to start/stop/console (API, bulk actions, console window), not only the file explorer.

## [1.6.0] – 2026-09-06

### Added

- File rights are split into read (list/download) and write (upload/edit/delete). Existing `vm.files` / `lxc.files` still mean both.
- Per-guest rights on the user: pick one LXC or VM and set e.g. files only, independently of the role.
- Windows VMs no longer offer the file explorer (Linux guests and LXC unchanged).

## [1.5.10] – 2026-09-06

### Changed

- Guest-only users (Nothing) no longer receive host URL, credentials, notes or host names from the API. The guest table and guest page hide host/node; search does not show host names.
- A Nothing account without grants sees a single empty page: "Keine Freigaben".

## [1.5.9] – 2026-09-06

### Added

- System role **Nothing**: operate assigned VMs/containers (start/stop/console/files) without host inventory, storage, backups, or dashboard.
- Granting a single LXC (or VM) to a Nothing user shows only that guest. Hosts stay hidden in the nav and search.

## [1.5.8] – 2026-09-06

### Changed

- Guest upload resume matches the same file (size plus SHA-256 of the first 64 KB), not just the destination name.
- Incomplete `.proxora-part` files show in the folder with Discard; parts older than 14 days are removed on listing. Deleting the destination also clears leftover sidecars if the ISO never landed.

## [1.5.7] – 2026-09-06

### Changed

- Guest uploads write to a `.proxora-part` sidecar, then rename only after the guest file size matches. Abort leaves the part for resume; cancel no longer replaces the destination with a truncated ISO.
- A partial upload can be resumed from the byte already on the guest.
- Large uploads no longer fall back silently to HTTP/2 PUT (~2 MB/s). If WebSocket is blocked, the UI says so.

## [1.5.6] – 2026-09-06

### Changed

- Guest uploads of large files (ISO and similar) now go over WebSocket instead of HTTP/2 PUT. Chrome plus nginx/OpenResty caps a single HTTP/2 stream around 2 MB/s even when the WAN is much faster; the console already used WebSocket (HTTP/1.1), and uploads now take the same path.

## [1.5.5] – 2026-09-06

### Fixed

- Guest file uploads failed immediately with "Transfer abgelaufen oder ungültig". The JSON ticket was stored in the Next.js bundle while the stream handler looked in the separate Node server bundle; both now share one ticket map.

## [1.5.4] – 2026-09-06

### Fixed

- Guest ISO uploads were capped at ~2.1 MB/s because Next.js proxy cloned the PUT body (default 10 MB). Stream routes now skip that proxy and are handled on the Node HTTP server.

## [1.5.3] – 2026-09-06

### Changed

- Guest uploads on Linux/LXC stream over SSH `cat` instead of per-packet SFTP ACKs, so ISO-sized files are no longer capped around 2 MB/s. Windows guests stay on SFTP with larger write chunks. SSH compression is disabled for transfers.

## [1.5.2] – 2026-09-06

### Changed

- Guest SFTP uploads (and downloads) pipeline many 32 KB SSH writes/reads at once, so large files like an ISO are no longer limited to one packet per round-trip.
- Transfer progress shows throughput (MB/s) and estimated remaining time for upload and download.

## [1.5.1] – 2026-09-06

### Fixed

- Guest file transfers of multi-GB files (e.g. a Windows ISO) no longer fail with "Transfer abgelaufen oder ungültig". The ticket survives HEAD probes and proxy retries and stays valid for 30 minutes.

## [1.5.0] – 2026-09-06

### Changed

- Guest console and files open in a small extra browser window instead of expanding on the guest page. The same window is reused if it is already open. Console (VGA/serial) and the file explorer fill that window.

## [1.4.20] – 2026-09-06

### Added

- Guest files: confirm before overwriting existing names on upload; rename files and folders in the same directory; editor line numbers and Ctrl/Cmd+F search; SSH private key (and optional passphrase) alongside password.

## [1.4.19] – 2026-09-06

### Changed

- Guest file transfers show percent plus sizes with two decimal places (e.g. 2,14 GB). The editor formats JSON and HTML/XML on open and via a Format button.

## [1.4.18] – 2026-09-06

### Changed

- Guest SFTP (LXC and SSH fallback) streams download, upload and editor save with no size cap. Files go SSH → HTTP without JSON/base64. Progress, drag-and-drop and multi-file upload. The in-browser editor still has to hold the text in RAM (warning above 32 MB). QEMU guest agent stays at 48 KB.

## [1.4.17] – 2026-09-06

### Added

- LXC/SFTP guest file download streams over SSH (one-time ticket + HTTP GET). Files up to 16 GB (e.g. 4 GB) go to the browser download, not through JSON/base64. Edit and upload stay at 8 MB.

## [1.4.16] – 2026-09-06

### Added

- Guest files explorer (sidebar, breadcrumbs, size/date columns). Running VMs with QEMU guest agent open the filesystem without SSH. LXC still needs SSH in the container (Proxmox has no LXC file API). Agent read/write capped at 48 KB; SFTP stays at 8 MB.

## [1.4.15] – 2026-09-06

### Changed

- Migrate is hidden on standalone hosts (no cluster / no other online node). Clone stays: it runs on the same node and does not need a cluster. The API rejects migrate without a valid target node.

## [1.4.14] – 2026-09-06

### Added

- Guest file panel (SFTP): browse, edit, upload, download, mkdir and delete on a running VM or LXC. Proxora SSHs to the guest IP (not the PVE datastore). Requires SSH in the guest. Cap 8 MB. New permissions `vm.files` / `lxc.files`. Colleague hosts proxy the SSH through the owning Proxora. Custom WireGuard share checkboxes need the new permission ticked.

## [1.4.13] – 2026-09-06

### Changed

- Create wizards load nodes, storage and bridges first. ISO/template lists and used IPs follow in extra requests (`?media=1`, `?ips=1`). Storage pickers use cluster inventory when it already has content types.
- Storage overview bars come from `cluster/resources`. ZFS disk details load when a pool is opened. User/role guest pickers fetch one inventory per expanded host (`GET /api/hosts/:id/guests`).

## [1.4.12] – 2026-09-06

### Changed

- ISO/template catalog paints first; volume usage loads in a second request (`?usage=1`). Config probes skip templates, scan only VMs or LXC, and run at most 4 at a time.
- Storage and backup file listing use one cluster `/storage` call: shared stores once, local stores per node, content fetches capped at 4. ISO/template volume lists cache 20s.
- Dashboard waits 8s for colleague (PEER) hosts and 3s locally. Overview poll is 90s; inventory cache is 15s. Search skips offline/maintenance hosts.
- Node discovery for APT, ZFS, backups, updates, tasks, storage, and create options uses the inventory cache. `esbuild` is a build-time dependency.

## [1.4.11] – 2026-09-06

### Changed

- Remaining Proxmox guest lists (disk watch, backups, storage, tasks, VMID/IP checks) use the 10s inventory cache. Disk watch no longer prefetches guest IPs.
- Dashboard overview and guest lists wait at most 3s per host and return the rest if one node hangs.
- Guest IPs load only for visible running rows (`POST /api/dashboard/guest-ips`), not for the whole inventory.
- Host status uses cluster-resources storage; backup archives load from `/api/hosts/:id/backups/files` (jobs stay on the overview).
- Virtualized guest tables keep a sticky header and measure row height. Docker seed is compiled to `dist/seed.cjs`; `tsx` is a devDependency.

## [1.4.10] – 2026-09-05

### Changed

- Dashboard overview no longer waits on the full guest list or IP probes; guests load from `/api/dashboard/guests`. Search, dashboard, and host status share a 10s per-host inventory cache from one `cluster/resources` call.
- Guest tables virtualize when more than 48 rows are visible. Peer sync runs every 60s and is kicked immediately after pairing or share changes.
- Docker runtime image installs production dependencies only (`npm ci --omit=dev`).

## [1.4.9] – 2026-09-05

### Fixed

- Consoles on colleague (shared) hosts work: the federation websocket queues the Proxmox handshake until the node socket is open. Host Terminal is shown when the share includes `hosts.console`.

## [1.4.8] – 2026-09-05

### Changed

- Dashboard guest table: Host filter, Host/Node as two lines (host name first), IPs listed completely, delete as trash icon aligned with the other actions.
- Guest IPs load with the dashboard instead of appearing on a later poll. Empty DHCP results retry after 20s; LXC also reads runtime interfaces.

## [1.4.7] – 2026-09-05

### Changed

- WireGuard host shares can override the view/control/create level with the same permission checkboxes as user host access (including host updates). Empty custom lists still inherit the share level.

## [1.4.6] – 2026-09-05

### Changed

- User host access can override the role with the same permission checkboxes (including host updates). Uncustomized hosts still inherit the role.

## [1.4.5] – 2026-09-05

### Fixed

- Guest-network settings keep focus while typing (row keys no longer follow the CIDR).

### Changed

- Creating a VM/CT on a colleague host uses the networks that colleague configured. Local settings only apply to your own hosts.

## [1.4.4] – 2026-09-05

### Changed

- Deleting a VM or container confirms **Shut down and delete**, stops the guest first if needed, then removes it. Optionally pick which backup archives to delete with it.

## [1.4.3] – 2026-09-05

### Changed

- New VM/CT IDs (and static IPs) are unique only in the target scope: local hosts among themselves, a colleague cluster only against that cluster.

## [1.4.2] – 2026-09-05

### Fixed

- Federation to a colleague host no longer dies on large Proxmox payloads over WireGuard: client MTU is 1280, TCP MSS is clamped, and the colleague Proxora IP is added to AllowedIPs when missing. Error text includes the underlying reason.

## [1.4.1] – 2026-09-05

### Changed

- Federation pairing is a **shared secret** both sides type (no invite blobs). WireGuard still encrypts the tunnel; the secret authenticates the Proxora API so other clients on the same WG net cannot use shares.

## [1.4.0] – 2026-09-05

### Changed

- WireGuard federation is cross-server: import the colleague's client `.conf` (their WG VM), set **their Proxora IP**, exchange invites, and share your own hosts. They do the same toward you. No shared hub and no site-to-site between the WG servers is required.

## [1.3.4] – 2026-09-05

### Fixed

- WireGuard sidecar image builds again: Alpine 3.21 has no `wireguard-go` package, so the image uses Alpine 3.22.

## [1.3.3] – 2026-09-05

### Changed

- WireGuard is its own sidebar page (`/wireguard`), not a block on Settings.

## [1.3.2] – 2026-09-05

### Added

- Import a WireGuard client `wg0.conf` (file or paste) on the WireGuard page. PrivateKey, Address, server peer, AllowedIPs, keepalive, and PresharedKey are applied; DNS and `0.0.0.0/0` are ignored so the container keeps LAN/DNS.

## [1.3.1] – 2026-09-05

### Changed

- WireGuard is a **client** to an external server VM. Proxora no longer listens on UDP 51820 or peers colleague instances directly; federation HTTP uses the WG addresses through the hub.

## [1.3.0] – 2026-09-05

### Added

- WireGuard client inside Proxora (Docker sidecar). Exchange invites with another Proxora, share selected hosts (view / control / create), and manage them in a separate “colleague” group. Optional client config for an existing WireGuard server.

## [1.2.5] – 2026-09-05

### Added

- RAM presets (128 MiB–64 GiB) when editing VM and container hardware, matching create.

## [1.2.4] – 2026-09-05

### Fixed

- Creating a VM or container updates Address and Gateway when the guest ID or host changes, as long as the IP is still the auto suggestion.

### Added

- RAM presets from 128 MiB to 64 GiB next to the numeric field when creating VMs and containers.

## [1.2.3] – 2026-09-05

### Changed

- Host Upgrade is disabled when that node has no pending APT packages.

## [1.2.2] – 2026-09-05

### Changed

- Proxora self-update cannot be started when no newer version is available.

## [1.2.1] – 2026-09-05

### Fixed

- After a host upgrade the package list is checked again (when the upgrade shell ends or the console is closed). The UI keeps that result instead of reloading the stale Proxmox changelog.

## [1.2.0] – 2026-09-04

### Added

- Cloud-Init drive and IPv4 (DHCP or static) when creating a QEMU VM, matching LXC create.
- Host maintenance mode in the host list and host detail (pauses health checks and dashboard inventory).

### Changed

- Guest-create options reuse the IP cache instead of fetching every guest config.
- Backups, storage, and tasks show a loading skeleton or empty state instead of a blank first paint.

## [1.1.9] – 2026-09-04

### Added

- VM and LXC migration to another cluster node from the guest detail page (local disks included).
- Bulk start / shutdown / reboot / force-stop on the guest tables.
- Guest IPv4 column on dashboard and VM/LXC lists (config, then QEMU guest agent for DHCP).

## [1.1.8] – 2026-09-01

### Changed

- Dashboard no longer starts QEMU guest-agent disk probes on every poll; cached values still show immediately and fill via disk watch / VM detail.
- Inventory loads filtered `cluster/resources` (`type=node` and `type=vm`) instead of the full untyped dump.
- Tasks poll every 30s when idle and every 3s while a task is running.
- Host detail, storage/ZFS, backups, audit, and guest live metrics refresh less often; lists keep previous data while refetching.
- Changing the shell font size no longer reconnects the terminal.

### Fixed

- Host terminal shows a Sys.Console hint when the Proxmox token lacks that privilege.

## [1.1.7] – 2026-09-01

### Added

- Full-page host terminal (node shell) from the host list and host detail, including a node picker for clusters.

## [1.1.6] – 2026-09-01

### Removed

- VGA console resolution presets and QEMU keyboard layout selector.

### Changed

- Dashboard no longer waits on QEMU guest-agent disk probes; cached values are shown immediately and missing values fill in the background.
- GitHub self-update checks are cached longer and skip extra git/SHA lookups when a release version is already known.

## [1.1.5] – 2026-09-01

### Fixed

- Dashboard and VM list show guest disk usage for running QEMU VMs (QEMU Guest Agent `get-fsinfo`), matching the VM detail page.

### Added

- VGA console display modes: fit, 1:1, and guest resize presets (1024×768 through 1920×1080).
- QEMU keyboard layout in the VGA toolbar and VM hardware config, including Deutsch.

## [1.1.4] – 2026-08-30

### Changed

- Language switcher shows DE and EN flags next to the labels.

## [1.1.3] – 2026-08-30

### Fixed

- Standard preview and Standard skin keep the original neon palette when another skin is selected.

## [1.1.2] – 2026-08-30

### Fixed

- Harbor skin lets the main pane scroll again.

## [1.1.1] – 2026-08-30

### Changed

- Operator, Atelier, Brutal, and Harbor now have their own palettes (phosphor, paper, hazard yellow, navy/teal). Standard is unchanged.
- Theme picker shows a live mini-preview of each skin instead of a dropdown.

## [1.1.0] – 2026-08-30

### Added

- Four additional UI skins besides Standard (Operator, Atelier, Brutal, Harbor). Same palette, different type, density, edges, and atmosphere. Switch in Settings, the sidebar, or on the login page; choice is stored locally.

## [1.0.88] – 2026-08-30

### Security

- ISO/template delete requires `storage.delete` and only accepts `iso/` / `vztmpl/` volids.
- Password change and TOTP disable invalidate other sessions.
- Notification webhooks reject loopback, link-local, and RFC1918 URLs.
- Settings API only exposes `guest-ip`; watch-state keys are no longer writable there.
- New installs get a random PostgreSQL password instead of `proxora`.

### Changed

- Guest table start/shutdown/reboot follow guest status; config refetch no longer overwrites unsaved edits.
- Clone dialog keeps a manually entered VMID.
- Updates and audit pages are translated (DE/EN) with loading and empty states.

## [1.0.87] – 2026-08-30

### Changed

- Clone/create VMID checks use cluster guest lists only; config/IP scans run only when a static IP is set.
- After login, return to the page you were sent from (`?next=`), with open-redirect protection.
- VM/LXC/host lists and guest detail show loading and error states instead of an empty table.
- Unused Redis service, unused npm packages, and leftover UI primitives are gone.

### Added

- 404 page and translated login errors (credentials, TOTP, rate limit).
- Empty state when no hosts are configured.

## [1.0.86] – 2026-08-30

### Changed

- Proxmox HTTP clients are reused per host (keep-alive + ticket cache) and closed when the host is updated or deleted.
- Clone dialog loads only the next free VMID, not the full ISO/storage/IP options payload.

### Added

- App-wide error and loading pages for route failures and navigation.

### Removed

- Unused ISO-9660 builder and guest-note cache left over from list N+1 fetches.

## [1.0.85] – 2026-08-30

### Changed

- VM/LXC lists reuse the dashboard cache (one Proxora request instead of one per host).
- Guest detail polls only live status (`?light=1`); config/snapshots stay put so unsaved edits are not reset.
- Clone, backup, and restore load their heavy APIs when the dialog opens, not on every guest page.
- Command search waits 250ms after typing before hitting Proxmox.

## [1.0.84] – 2026-08-30

### Changed

- Lists and dashboard load from cluster resources only (no per-guest config/agent round-trips). Used-disk from QEMU agent stays on the VM detail page.
- Polling is slower on overview screens (dashboard/VMs/LXC 30s, host 20s, guest detail 12s) and does not refetch in background tabs.
- Host status uses cluster node resources instead of one status call per node.
- Dashboard clock is isolated so the guest table does not re-render every second.

## [1.0.83] – 2026-08-30

### Added

- VGA clipboard: Ctrl+V / the clipboard button types host clipboard into the guest (QEMU VGA does not sync the Windows clipboard).
- VM OS type is a dropdown. Switching to Windows applies the Windows hardware profile (host CPU, OVMF, …); save to write it. This does not reinstall the guest.

## [1.0.82] – 2026-08-30

### Added

- VM hardware: CPU type, BIOS, machine, VGA, and SCSI controller are editable. A Windows profile fills host CPU, OVMF/q35, VirtIO-SCSI, agent, autostart, and net firewall without turning VGA off (console stays usable).
- Windows VM create uses `cpu=host`, autostart, and `firewall=1` on net0 (same as a typical Win11 guest, with display kept).

## [1.0.81] – 2026-08-30

### Fixed

- VGA keyboard: capture keys on the window as soon as the session is connected (not only after a canvas click). Space/arrows are preventDefault’d so they go to the guest instead of scrolling the page.

## [1.0.80] – 2026-08-30

### Fixed

- VGA keyboard: send standard RFB KeyEvents (PVE does not use QEMU’s extended key encoding, so those frames were ignored). Keys are captured on the window while the console is grabbed, not only when the canvas has focus.

## [1.0.79] – 2026-08-30

### Fixed

- VGA mouse/keyboard: do not rewrite `tablet` on a running VM when PVE already defaults it on (USB HID reset left the picture alive but input dead). Stop calling `focus()`/`scaleViewport` on every ResizeObserver tick.

## [1.0.78] – 2026-08-30

### Fixed

- VGA console shows the picture without going fullscreen. The noVNC surface now has a real height (percentage height was 0), and mouse mapping is refreshed after layout and fullscreen so clicks work.

## [1.0.77] – 2026-08-30

### Fixed

- VGA console mouse/keyboard: do not stretch the noVNC canvas (that broke click mapping), show a local cursor when QEMU sends none, and enable USB tablet so the pointer is absolute.

## [1.0.76] – 2026-08-30

### Fixed

- VM serial console: add `serial0: socket` (on create and when opening Serial). Without it PVE only returns “unable to find a serial interface”.
- VM VGA: do not send the PVE ticket into QEMU RFB when `generate-password` already authenticated the session. Headless VMs (`vga=none`) get a clear error instead of a dead noVNC session.

## [1.0.75] – 2026-08-30

### Fixed

- Self-update picks the highest git tag across GitHub sources. `github.com/releases/latest` can stay on the previous tag for a while after publish; that must not roll an update back.

## [1.0.74] – 2026-08-30

### Fixed

- Self-update no longer fails with “Latest GitHub release not found” when `api.github.com` is rate-limited (403). The updater resolves the latest tag via `github.com/releases/latest` and git tags instead of the REST API.

## [1.0.73] – 2026-08-30

### Fixed

- Self-update no longer stays pinned to an old GitHub tag. A leftover `target` file (e.g. v1.0.71) made every “Jetzt aktualisieren” rebuild the same release.

## [1.0.72] – 2026-08-30

### Fixed

- VM VGA console (noVNC): do not inject the PVE ticket into a live RFB stream. Modern PVE starts VNC immediately; the extra ticket line closed the socket (Windows guests included).
- Windows VM create now enables OVMF (q35), EFI, and TPM 2.0 so Win11 can actually boot.

## [1.0.71] – 2026-08-30

### Added

- Backup now and job runs show live vzdump progress (percent + log), same as restore.

## [1.0.70] – 2026-08-30

### Removed

- VM create no longer asks for static IP, DHCP, or Cloud-Init. ISO installs ignore those settings; LXC create is unchanged.

## [1.0.69] – 2026-08-30

### Added

- VM create: pick any disk storage (LVM, ZFS, iSCSI, …) with type and free space, SCSI controller Single/Multi, and an iSCSI LUN when the target is iSCSI.

## [1.0.68] – 2026-08-30

### Added

- VM create accepts a second CD (VirtIO). Windows install ISO goes to `ide2`, VirtIO drivers to `ide3`.

## [1.0.67] – 2026-08-30

### Fixed

- VM VGA console: noVNC now receives the QEMU VNC password after the PVE `OK` handshake, so the session authenticates instead of stalling on “connecting”.

## [1.0.66] – 2026-08-30

### Changed

- Website no longer shows inbox, disk-full, or APT banners. Alerts still go to Discord.

## [1.0.65] – 2026-08-29

### Fixed

- Production build typecheck: restore `invalidateGuestNoteCache` import on the VM action route.

## [1.0.64] – 2026-08-29

### Added

- ZFS pool health alerts (inbox / Discord) when a pool or disk is degraded.
- Backup jobs pick guests from a checkbox list.

### Changed

- Self-update tracks GitHub **releases**, not `main`.
- VM disk usage in lists and detail comes from qemu-guest-agent `get-fsinfo` (cluster `disk=0` is ignored). New VMs get `agent: 1`.

## [1.0.63] – 2026-08-29

### Fixed

- Self-update compose build no longer fails with `unable to upgrade to tcp, received 403`. `proxora-updater` uses the Docker socket directly; the app still does not.

## [1.0.62] – 2026-08-29

### Fixed

- Inbox popover is portaled next to the sidebar so it is no longer clipped by the shell.

## [1.0.61] – 2026-08-29

### Fixed

- Disk-full alerts no longer fire for VMs whose usage cannot be read (no guest agent, 0/0, or tiny leftover mounts at 100%). Unreadable LXC disks (`disk=0`) are skipped the same way.

## [1.0.60] – 2026-08-29

### Added

- In-app inbox for notifications, with links to Storage / VM / Container.
- Disk alert threshold in Settings (default 90 % / 85 %).
- Storage rows and a banner when a datastore is above the threshold.

### Changed

- Disk alerts persist across restarts. Inactive storage is ignored. VMs are measured via qemu-guest-agent, not image allocation.
- Existing Discord event lists pick up newly introduced topics until the channel is saved again.
- Self-update runs the local apply script through `docker-socket-proxy`. The app no longer mounts the install tree.

## [1.0.59] – 2026-08-29

### Added

- Discord and in-app notifications when a datastore or guest disk reaches 90% (once, until usage drops below 85%). Channels with a custom event list must enable **Disk fast voll**.

### Security

- The app container no longer mounts `docker.sock`. Self-update writes a request file; sidecar `proxora-updater` owns the socket and runs the apply script.

## [1.0.58] – 2026-08-29

### Added

- VGA console explains when the VM is stopped, sends the clipboard, and has a labeled Ctrl+Alt+Del.
- Task guest names link to the VM or container.
- Snapshot from the VM and container lists.

## [1.0.57] – 2026-08-29

### Added

- Tasks page filters by host, guest kind, status and type, shows guest names, live log progress, and can cancel running tasks.
- Storage lists files per datastore (ISO, templates, disks, unused volumes) with delete and in-use warnings.
- VM console defaults to VGA via noVNC; serial/xterm remains available as a toggle.

## [1.0.56] – 2026-08-29

### Fixed

- LXC/VM disk size in **Disks** uses the Proxmox resize API, so growing rootfs (e.g. 8 → 16 GiB) actually expands the volume.

## [1.0.55] – 2026-08-29

### Added

- Templates page has an ISO tab (catalog + URL download, update, delete) with the same progress dialog as LXC templates.
- Create VM/container shows a progress dialog and opens the new guest when done.
- Create forms link to Templates when no ISO or LXC template is installed.
- Deleting a template or ISO warns when a guest still references it.

## [1.0.54] – 2026-08-29

### Changed

- Template download/update dialogs close automatically after success, matching restore.

## [1.0.53] – 2026-08-29

### Added

- Templates can be updated when a newer catalog version exists, deleted from storage, and show live download/update progress.

## [1.0.52] – 2026-08-29

### Fixed

- Templates page lists locally installed CT images (e.g. Debian 13.1-2) even when the Proxmox catalog has a newer filename, with the same search/filter/scroll pattern as other tables.

## [1.0.51] – 2026-08-29

### Changed

- LXC template downloads live on a dedicated **Templates** nav page. Creating a container only selects already downloaded templates.

## [1.0.50] – 2026-08-29

### Added

- Download LXC templates from the Proxmox catalog (create container form and Storage page), with live task progress.

## [1.0.49] – 2026-08-29

### Changed

- Create and clone suggest the next free VMID across **all** Proxora hosts, not only the selected one (e.g. 246 on pve-power and 250 on pve-main → 250).

## [1.0.48] – 2026-08-28

### Changed

- Closing the host upgrade console refreshes that node's APT package list automatically.

## [1.0.47] – 2026-08-28

### Changed

- Restore dialog closes automatically after a successful restore.

## [1.0.46] – 2026-08-28

### Added

- Restore dialog shows live Proxmox task output and a progress bar (percent from vzdump/qmrestore/vzrestore logs).

## [1.0.45] – 2026-08-28

### Added

- Restore of a running VM or container: confirmation **Container/VM herunterfahren und Backup einspielen**, then shutdown (force-stop if needed) before the backup is applied.

## [1.0.44] – 2026-08-27

### Added

- Storage/ZFS copy follows DE/EN.
- Guest lists show the Proxmox description under the name (searchable).
- Discord event **Task fehlgeschlagen** for failed start/stop/snapshot (UI and polled Proxmox tasks).

## [1.0.43] – 2026-08-27

### Fixed

- CSRF rejects cross-site POSTs that omit `Origin` but send `Sec-Fetch-Site: cross-site` or a foreign `Referer`. Same-origin UI, LAN Host matching, `APP_ALLOWED_ORIGINS`, and curl without those headers still work.

## [1.0.42] – 2026-08-27

### Added

- Guest lists show Proxmox tags; filter by tag or search name/ID/tag.
- Table headers sort by ID, name, host, status, CPU, RAM, disk, and uptime.
- Discord event **Backup fehlgeschlagen**, including scheduled vzdump jobs (polled each minute).

## [1.0.41] – 2026-08-27

### Changed

- Guest CPU is shown as a share of allocated vCPUs (no longer divided by core count).
- Dashboard host CPU is weighted across all nodes; uptime is the shortest live node.
- Dashboard guest table has search, status filter, and start/stop/reboot/console/delete.
- Offline or failing hosts are listed explicitly instead of dropping their guests silently.
- Dashboard loads nodes and guests in one Proxmox `cluster/resources` call per host.

## [1.0.40] – 2026-08-27

### Changed

- Dashboard guest rows (VMs and LXC) show RAM and disk as used/total size, plus CPU cores and uptime.
- LXC core count is taken from Proxmox `maxcpu` when `cpus` is missing.

## [1.0.39] – 2026-08-27

### Added

- Hosts can be edited after add (name, URL, notes, credentials).
- User scope picks VMs/containers from a checkbox list, with a role+scope preview.

### Changed

- Host, guest-config, and self-update copy follows DE/EN.
- Host detail shows every node (metrics, console, reboot/shutdown), not only the first.

## [1.0.38] – 2026-08-27

### Changed

- Proxora self-update has its own sidebar item (`/proxora`) instead of living under Settings.

## [1.0.37] – 2026-08-27

### Changed

- Roles are per-action (start vs shutdown vs force-stop vs config vs snapshot, …) instead of coarse `hosts.edit` / `vm.edit`.
- Users can be limited to selected hosts **and** individual VMs/containers.
- Navigation and action buttons follow the same fine permissions.

## [1.0.36] – 2026-08-27

### Added

- TOTP 2FA at sign-in (Authenticator app). Enable/disable under Settings.
- CPU/RAM usage bars on VM and container lists (and the dashboard guest table).
- Guest networks are configurable under Settings (defaults + optional per-host override).
- Create forms skip IDs whose implied IP is already taken and warn when VMID > 254.

### Changed

- Discord reports create/delete/backup **after** the Proxmox task finishes (OK/error + duration).
- Guest start/stop/delete in the list waits for the UPID, then refreshes the table.
- VM static IP is written via Cloud-Init only when that option is on (ISO installs default off).
- Notification channels are Discord/webhook only (no unused email type).

## [1.0.35] – 2026-08-27

### Changed

- Create forms suggest the next **smaller** free VMID across all nodes (243 + 244 → 242).
- Static IPv4 uses presets `192.168.178.0`, `192.168.1.0`, `192.168.2.0` and fills the last octet from the VMID (`242` → `192.168.178.242`).

## [1.0.34] – 2026-08-27

### Changed

- Discord embeds always show **Name**, **ID**, **Host**, and **Node**.
- Deleting a VM or container from the detail page returns to `/vms` or `/containers`.

## [1.0.33] – 2026-08-27

### Changed

- Discord notifications are structured embeds posted as **Proxora** (name + icon), not plain text.

### Added

- Test button on Discord channels (and on the add form) to send a sample embed.

## [1.0.32] – 2026-08-27

### Added

- Discord/webhook channels can choose which events to post (VM/LXC create/delete, host online/offline, host updates, backups).

## [1.0.31] – 2026-08-27

### Added

- Existing backups can be filtered by search, type, storage, and time range.

## [1.0.30] – 2026-08-27

### Added

- Backup jobs can be created, edited, enabled/disabled, run immediately, and deleted.
- Existing backups can be restored (replace + optional start) or deleted from the Backups page and guest view.

## [1.0.29] – 2026-08-27

### Added

- German/English UI with a DE/EN switcher in the sidebar and on the login page.
- Clone a VM or container from the guest detail view.
- Optional start after create for VMs and containers.
- Change the signed-in user's password under Settings.

### Changed

- Creating a VM uses a short single-page form (same idea as LXC).
- Sidebar settings are one entry: Proxora self-update, notifications, and password live on `/settings`. `/proxora`, `/settings/notifications`, and `/settings/security` redirect there.

## [1.0.28] – 2026-08-27

### Changed

- Destructive actions no longer require typing UPDATE/UPGRADE/DELETE. A click in the confirm dialog is enough.

## [1.0.27] – 2026-08-27

### Fixed

- Native dropdown options use dark color-scheme and dark-on-light option text so the open list is readable.

## [1.0.26] – 2026-08-27

### Fixed

- Container create uses a short form (DHCP/static, auto node/CT-ID/storage/bridge) and no longer sends empty Proxmox fields that made create fail.

## [1.0.25] – 2026-08-27

### Changed

- ZFS pools are shown on the Storage page. The separate sidebar item is gone (`/zfs` redirects).

## [1.0.24] – 2026-08-27

### Fixed

- Sidebar stays pinned to the viewport; only the main content scrolls.

## [1.0.23] – 2026-08-27

### Changed

- UI follows Dockora’s neon dark theme (Orbitron, magenta/purple/cyan, dark-only sidebar and dashboard).

## [1.0.22] – 2026-08-27

### Fixed

- Docker image build failed TypeScript check (`hostId` on APT alert objects). Self-update can complete again.

## [1.0.21] – 2026-08-27

### Fixed

- Self-update no longer dies on a dirty or diverged `/opt/proxora` git tree (`merge --ff-only`). It resets to GitHub `main`, keeps `.env`, and records the real Compose error in `.proxora-update-compose.log`.

## [1.0.20] – 2026-08-27

### Fixed

- After a Proxora or host restart, and after a dropped connection, hosts are probed again until they are online (every 15s while down, every 60s as health check). A live request that marks a host ERROR triggers a reconnect after 3s.

## [1.0.19] – 2026-08-27

### Added

- Host package lists refresh automatically every 3 hours. When new updates appear, Proxora shows a banner, a sidebar badge, a toast, and (if configured) Discord/webhook notifications.

## [1.0.18] – 2026-08-27

### Changed

- Guest config also hides CPU-Units (`cpuunits`).

## [1.0.17] – 2026-08-27

### Fixed

- Host updates no longer call the nonexistent Proxmox path `/apt/upgrade`. Package lists refresh via `apt update` and wait for the task; applying updates opens the same node upgrade shell as the PVE GUI.
- Guest config no longer shows CPU type (`host`) or CPU limit.

## [1.0.16] – 2026-08-27

### Changed

- Guest config is split into CPU/RAM, Allgemein, Disks, Mountpoints, Netzwerk.
- LXC bind-mounts match `pct set <id> -mp0 /host/dir,mp=/container/mount/point`. Storage volumes remain a second mount type.

## [1.0.15] – 2026-08-27

### Changed

- Guest detail is one page (no tabs). Power buttons follow running/stopped state. LXC config can add `mpN` mountpoints.

## [1.0.14] – 2026-08-27

### Changed

- VM/LXC detail shows live CPU, RAM, disk and network usage. Config is a form for cores, memory, disks, NICs and all other Proxmox keys — not JSON.

## [1.0.13] – 2026-08-27

### Changed

- Dashboard guest table includes the host. Host cards show cores plus RAM and storage as used/total sizes (GB/TB), not only percentages.

## [1.0.12] – 2026-08-27

### Changed

- Dashboard shows one ID-sorted list of all VMs and LXC (smallest ID first). Self-update moved to Settings → Proxora. Recent activity removed from the dashboard.

## [1.0.11] – 2026-08-27

### Fixed

- Host connections are re-probed on startup so a self-update no longer leaves hosts stuck in ERROR.
- ENCRYPTION_KEY is read at runtime (not inlined at Docker build). Decrypt failures show a clear credential error instead of OpenSSL noise.

## [1.0.10] – 2026-08-27

### Fixed

- Self-update prunes unused Docker images, stopped containers, and build cache **before** (and after) the rebuild, and aborts if less than 4 GB is free.

## [1.0.9] – 2026-08-27

### Fixed

- Confirm dialogs (self-update and others) close immediately after confirmation instead of staying open until the action finishes.

## [1.0.8] – 2026-08-27

### Fixed

- Self-update no longer reports an update when the running version matches GitHub (git SHA drift is ignored).

### Added

- Dashboard lists every VM and CT ID (with name, host, status).
- ZFS page shows per-disk green/amber/red status and a pool summary (“Alle Platten grün”).

## [1.0.7] – 2026-08-27

### Added

- Hosts can be added with Proxmox **root / PAM password** (`root@pam`). The add-host dialog defaults to password auth; `root` is stored as `root@pam`. API tokens remain available.

## [1.0.6] – 2026-08-27

### Fixed

- Session cookie is no longer `Secure` on HTTP. Production + `http://192.168.x.x:3000` previously dropped the cookie in the browser, so login appeared to succeed but never stayed signed in.
- Installer sets `APP_URL` to the machine LAN IP (`http://<ip>:3000`) instead of localhost. HTTPS `APP_URL` (reverse proxy) is left unchanged.

## [1.0.5] – 2026-08-27

### Fixed

- CSRF no longer treats `APP_URL=http://localhost:3000` as the only allowed origin. Login from a LAN IP (`http://192.168.x.x:3000`) is allowed when it matches the request `Host`.

## [1.0.4] – 2026-08-27

### Fixed

- Production start no longer uses `tsx` for the Next.js custom server. The server is compiled with esbuild and started with `node dist/server.cjs`.
- Custom server no longer loads `next/headers` at process boot (WebSocket console used the App-Router session module). That left Next.js without `AsyncLocalStorage` (`Invariant: AsyncLocalStorage accessed in runtime where it is not available`).

## [1.0.3] – 2026-08-27

### Fixed

- Docker `npm ci` failed because Prisma `binaryTargets` used `debian-openssl-3.0` instead of `debian-openssl-3.0.x` (`prisma generate` in postinstall)

## [1.0.2] – 2026-08-26

### Fixed

- Container boot no longer treats the Prisma CLI shim as missing (`-x` on a non-executable `node_modules/.bin` link)
- `prisma migrate deploy` is invoked via `node …/prisma/build/index.js` and retried until Postgres is reachable
- Prisma client `binaryTargets` include `debian-openssl-3.0.x` for the slim Node image

## [1.0.1] – 2026-08-26

### Fixed

- Production bind address: do not use Docker `HOSTNAME` (container id), listen on `0.0.0.0`
- Docker image build: provide dummy `DATABASE_URL` so `next build` / Prisma can compile
- Custom server is incompatible with Next.js `output: "standalone"` – removed
- wget installer waits until `/api/health` is up and prints username + password again at the end

## [1.0.0] – 2026-08-26

### Added

- First public release of **Proxora**, a central control plane for independent Proxmox VE hosts
- Host inventory, VM/LXC lifecycle, create wizards, xterm.js consoles
- Storage and ZFS health, Proxmox APT updates, tasks, audit log, RBAC
- In-app GitHub self-update with version display (`current → latest`) and live progress bar
- wget installer / updater (`scripts/install.sh`, `scripts/update.sh`)
- Docker Compose production stack (web, PostgreSQL, Redis)
- GitHub Actions CI (lint, typecheck, tests, build)
