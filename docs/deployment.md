# Deployment

## Docker Compose (recommended)

```bash
cp .env.example .env
# set ENCRYPTION_KEY, SESSION_SECRET, BOOTSTRAP_ADMIN_PASSWORD
docker compose -f docker-compose.prod.yml up -d --build
```

Services:

- `proxora` — Next.js + console proxy (`server/index.ts`)
- `proxora-wireguard` — userspace WireGuard in the Proxora network namespace. The container runs the read-only `docker/wireguard/entrypoint.sh` from the installed release even when a self-update reuses a cached image.
- `postgres` — application database
- `proxora-backup` — nightly `pg_dump` of the database into the `proxora_backups` volume
- `proxora-updater` — runs self-updates on request and keeps the WireGuard sidecar attached

Every service uses Docker's `json-file` log driver with rotation (`max-size: 10m`, `max-file: 3`), so container logs stay below about 30 MB per service.

The entrypoint runs `prisma migrate deploy`, seeds the admin user, then starts the HTTP server on port 3000.

## One-line install / update

```bash
wget -qO- https://raw.githubusercontent.com/MarcelRuh/proxora/main/scripts/install.sh | bash
wget -qO- https://raw.githubusercontent.com/MarcelRuh/proxora/main/scripts/update.sh | bash
```

The installer installs Docker Engine + Compose V2 when they are missing (`https://get.docker.com`; opt out with `PROXORA_SKIP_DOCKER_INSTALL=1`).

In-app: **Updates → Proxora self-update**. The UI shows `current → latest` and a live progress bar while Compose rebuilds. Set `PROXORA_INSTALL_DIR` to the host path that contains `docker-compose.yml` (the installer does this automatically).

The app container does **not** mount `docker.sock` and does **not** mount the install tree (so `.env` stays off the app). A sidecar (`proxora-updater`) has the Docker socket and starts the updater only when the app writes `/update-signal/request`. The request file is a trigger, not a command channel — the sidecar runs the local `scripts/self-update-apply.sh`. Compose build cannot run through `docker-socket-proxy` (HTTP 403 on TCP upgrade).

The wget installer prints username and password again in the final summary box. Re-running it keeps `.env` and rebuilds.

Self-update cleanup only considers numbered release images in `ghcr.io/marcelruh/proxora`. The running image and target version are retained while the new version is being prepared. If less than 2 GiB remains free after cleanup, free space on the installation disk and retry. The updater leaves stopped containers, build caches and unrelated images alone.

**Before upgrading from 2.7.9 or earlier**, move any manual database dumps and other personal files outside the installation directory. The old updater runs during this upgrade and can still remove these files. The automatic backup volume is separate.

An update resets the tracked files in the install directory to the release and removes unknown files inside the release's own folders (`app/`, `docker/`, `scripts/` and so on). Everything else at the top level, such as `proxora-backups/`, SQL dumps or override files, stays. Keep your own files out of the release folders.

A running update refreshes `.proxora-update.lock/heartbeat` every 15 seconds. If the updater is killed (host reboot, `docker kill`), the lock expires after two minutes, the app reports the interrupted update, and you can start it again. Locks left by versions without a heartbeat expire after one hour.

If a stack update fails, inspect the Compose logs before retrying. When the deployed Proxora container already uses the new release image, the updater records that version in `.env` even if another service failed. This avoids starting an older app against a migrated database. Otherwise, a failed update leaves the previous version pin in place.

## Environment

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL |
| `ENCRYPTION_KEY` | yes | ≥ 32 chars, prefer 64 hex |
| `SESSION_SECRET` | yes | cookie signing / rotation helper |
| `APP_URL` | yes in prod | Canonical public origin. The installer sets `http://<LAN-IP>:3000`. Leave HTTPS URLs untouched (reverse proxy). Cookie `Secure` follows this scheme. |
| `APP_ALLOWED_ORIGINS` | no | Extra CSRF origins, comma-separated |
| `TRUST_PROXY` | behind a proxy | `true` to take client IPs from `X-Real-IP` / rightmost `X-Forwarded-For`. Leave off when clients reach Proxora directly, or they can spoof their IP. |
| `BOOTSTRAP_ADMIN_PASSWORD` | first boot | change after login |
| `NEXT_PUBLIC_WS_URL` | no | only if WS is split |
| `PROXORA_INSTALL_DIR` | for self-update | Host path of the Compose install |
| `PROXORA_UPDATE_SIGNAL_DIR` | Compose | `/update-signal` shared with `proxora-updater` |
| `PROXORA_REPO` | no | default `MarcelRuh/proxora` |
| `PROXORA_TELEMETRY` | no | Anonymous GitHub usage ping (`stats` prerelease). Default on in production. Set `0` to disable. |
| `BACKUP_HOUR` | no | Hour (0–23, container time) after which the nightly dump runs. Default `3`. |
| `BACKUP_KEEP` | no | Number of daily dumps to keep. Default `7`. Zero or an invalid value disables deletion. |
| `TZ` | no | Time zone for `BACKUP_HOUR`, e.g. `Europe/Berlin`. Default `UTC`. |

WireGuard lives under **WireGuard** in the sidebar. Each Proxora is a **client of the colleague's WG server** (import their client `.conf`), then you enter **their Proxora IP** and the same **shared secret**. Share your own hosts; they do the reverse. No invite exchange. UDP 51820 is published only on the WG VMs. The sidecar uses MTU 1280 and TCP MSS clamping so Proxmox API payloads fit through the tunnel.

## Reverse proxy

Terminate TLS in Caddy/nginx and forward:

- `/` → `web:3000`
- `/ws/console` with WebSocket upgrade headers

Set `APP_URL` to the public HTTPS origin.
Set `TRUST_PROXY=true` and have the proxy set `X-Real-IP` (or append to `X-Forwarded-For`), otherwise login rate limits and audit logs see every client as the proxy's address.

## Backups

Manual downloads use the web container’s PostgreSQL 16 client and return plain SQL. The Docker build checks the `pg_dump` major version. Keep it aligned with both Compose database images when upgrading PostgreSQL. Treat the download as sensitive data.

The `proxora-backup` service dumps the database once a day after `BACKUP_HOUR` (and right after its first start) to `/backups/proxora-YYYY-MM-DD.dump` in the `proxora_backups` volume. Dumps use the `pg_dump` custom format and are checked with `pg_restore --list` before they replace the previous file. After a successful restore test, the service keeps the newest `BACKUP_KEEP` daily dumps. Failed writes leave the previous backups intact. Use a different filename pattern for manual copies. The volume lives outside the install directory, so updates and `git reset` do not touch it.

Both Compose files mount `proxora_backup_status` read-only in the app. The backup service records the dump and restore times separately. On the first run it waits for the application schema. It validates the newest daily archive in a fresh PostgreSQL 16 cluster as the unprivileged `postgres` user. The cluster uses a private socket, no TCP listener and a clean environment. A successful restore must include readable `User`, `Host` and `AuditLog` tables. The check has a 15-minute timeout. Allow space in the backup container for a temporary, uncompressed copy of the database. If verification fails, the service keeps older dumps and retries the check. Watch free space until it succeeds.

The dashboard and update settings show both results. A failed operation or a success older than 30 hours triggers the backup health check. When a timestamp is missing, the application gives the first run one hour. Users subscribed to `backup.failed` receive a warning and a recovery notice per incident and check. Restarting the app resets notification deduplication. Use `docker compose -f docker-compose.prod.yml logs --tail 100 proxora-backup` to investigate. Recreate both services when upgrading existing installations so the mounts and health check take effect. Keep an encrypted copy off this host.

Before deploying pending migrations to an existing database, the app writes a separate custom-format dump to `/pre-migration/proxora.dump` in `proxora_pre_migration`. It checks the archive list before replacing the previous copy. Failure stops startup. Check database connectivity, migration history, permissions and available space before retrying. Empty databases and fully migrated installations skip this extra dump. This volume contains sensitive records and is independent of daily retention.

List the dumps:

```bash
docker compose -f docker-compose.prod.yml exec proxora-backup ls -lh /backups
```

Restore a dump (this replaces the current data):

```bash
docker compose -f docker-compose.prod.yml stop proxora
docker compose -f docker-compose.prod.yml exec proxora-backup \
  sh -c 'pg_restore --clean --if-exists --no-owner --no-privileges -d "$PGDATABASE" /backups/proxora-YYYY-MM-DD.dump'
docker compose -f docker-compose.prod.yml start proxora
```

The dumps stay on the same Docker host. For off-site copies, copy the volume content elsewhere, e.g. `docker cp proxora-backup:/backups ./proxora-backups`.

Losing `ENCRYPTION_KEY` makes stored API tokens unrecoverable, even with a database dump. Back up the key in a secret manager, not in git.
