# Docker server

The server image is published to GHCR on every `main` push and `v*` tag,
for `linux/amd64` and `linux/arm64`:

```bash
docker pull ghcr.io/techguyowen/voxshelf:latest
docker run -d --name voxshelf --restart unless-stopped \
  -p 48291:48291 \
  -e GEMINI_API_KEY=AIza… \
  -v ./data:/app/data \
  ghcr.io/voxshelf/voxshelf:latest
```

Or build locally with Compose:

```bash
export GEMINI_API_KEY=AIza…
docker compose up --build -d
```

Then open `http://<server-lan-ip>:48291` — and use that same URL in your
desktop apps under **Settings → Library sync**.

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `API_KEY` | to lock the server | Shared key for the unlock screen + API/sync access (empty = open) |
| `GEMINI_API_KEY` | for TTS/AI | Server key (in-app keys override it per device; per-user access is gated in multi-user mode) |
| `GEMINI_TTS_MODEL` / `GEMINI_TEXT_MODEL` | no | Model overrides |
| `DATA_DIR` | no | DB + cache dir (default `/app/data` in the image) |
| `PORT` | no | Default `48291` |
| `MULTI_USER` | to enable accounts | `1` enables multi-user accounts (also via **Settings → Account**) |
| `ALLOW_SIGNUP` | no | `1` lets new users self-register (also toggleable by admins) |
| `ALLOW_SHARED_GEMINI_KEY` | no | `1` grants new users access to the server `GEMINI_API_KEY` by default |
| `TRUSTED_AUTH_HEADER` | for SSO proxy | Reverse-proxy SSO username header (e.g. `Remote-User`); keep `48291` private behind the proxy |
| `SYNC_SERVER_URL` / `SYNC_ENABLED` / `SYNC_INTERVAL_MS` | no | Optional server→server sync (see [SYNC.md](SYNC.md)) |

Health: `GET /api/health` (also the Docker `HEALTHCHECK`). `docker ps` shows
`healthy` once the server is up.

## Updating

```bash
docker compose pull   # published image, or: up --build -d to rebuild local
docker compose up -d
```

Migrations run automatically on boot. The SQLite schema is backward-added
only (new columns/tables), so downgrades stay readable.

## Backup & restore

Everything lives in the `./data` volume: `voxshelf.db` (+ `-wal`/`-shm`
while running) and `audio/` (cache, safe to exclude — it rebuilds on demand
at the cost of re-synthesis).

```bash
# Backup (stop first for a clean WAL checkpoint)
docker compose down
cp -a ./data ./data-backup-$(date +%F)
docker compose up -d

# Restore
docker compose down
rm -rf ./data && cp -a ./data-backup-YYYY-MM-DD ./data
docker compose up -d
```

For a portable backup without audio, use **Settings → Data export** in the
app (JSON, re-importable anywhere).

## Locking the server (API_KEY)

Without `API_KEY` the server is open — fine on a trusted LAN, but set a key
before exposing it further:

```bash
export API_KEY=$(openssl rand -hex 24)   # or put API_KEY=... in .env
docker compose up -d
```

With a key set, browsers see an unlock screen (stays unlocked 30 days per
device, lock icon re-locks), API clients must send
`Authorization: Bearer <key>`, and sync peers need the key in
**Settings → Library sync**. Only `/api/health` stays public.
Keep the key in `.env` (git-ignored), never in chat or screenshots.

## Exposing it safely

Even locked, treat this like a personal service (single shared key, no
per-user accounts, no rate limiting):

- Prefer LAN/VPN-only access (Tailscale, WireGuard, SSH tunnel).
- To expose it publicly, add HTTPS at a reverse proxy (Caddy, Cloudflare
  Tunnel) — the key travels in a cookie/header, so TLS matters off-LAN.
- Sync traffic is plain HTTP; use HTTPS at the proxy or a tunnel when
  leaving your LAN.

Minimal Caddy example (LAN + automatic HTTPS with your own domain):

```caddy
voxshelf.example.com {
    reverse_proxy 127.0.0.1:48291
}
```

## Multi-User Mode

Enable via **Settings → Account → Enable Multi-User Accounts**, or set
`MULTI_USER=1`. The first account created becomes admin (an existing
single-user `data/voxshelf.db` is inherited by that owner with zero-copy).

Each user gets an isolated SQLite database and media directory under
`data/users/<id>/`, so documents, folders, highlights, bookmarks,
pronunciation rules, settings, and the audio cache never leak across users.

Admins manage accounts under **Settings → Users**: create/disable/delete
users, reset passwords, set per-user storage quotas, manage invite codes
(`vxi_…` for invite-only sign-up when open registration is off), toggle
self-registration (`ALLOW_SIGNUP`), toggle default and per-user access to the
server `GEMINI_API_KEY` (`ALLOW_SHARED_GEMINI_KEY`), and optionally enable a
shared deduplicated TTS audio cache (`shared-audio/`, gated strictly per user
by each user's own `audio_cache` table).

Users can share documents read-only with specific users or everyone on the
server (`Share` menu on each library card); recipients see them under
**Shared with me** to preview or copy into their own library. Users create
personal sync tokens (`vxs_…`) for Desktop/Mobile sync under
**Settings → Account**.

### CLI Password Reset & Recovery

If an admin forgets their password, reset it directly against `DATA_DIR/auth.db`
(revokes all active sessions and re-enables the account):

```bash
# Docker
docker exec voxshelf node scripts/reset-password.mjs --list
docker exec voxshelf node scripts/reset-password.mjs <username>

# Local
DATA_DIR=./data node scripts/reset-password.mjs <username> [new-password]
```

If `[new-password]` is omitted, the script reads `VOXSHELF_NEW_PASSWORD` or
generates and prints a random 16-character password.

Optional reverse-proxy SSO: `TRUSTED_AUTH_HEADER` (plus
`TRUSTED_AUTH_NAME_HEADER`, `TRUSTED_AUTH_GROUPS_HEADER`,
`TRUSTED_AUTH_ADMIN_GROUP`, `TRUSTED_AUTH_ADMIN_USERS`, and
`TRUSTED_AUTH_FALLBACK_LOCAL`) auto-provisions users from a proxy username
header. Only enable this behind a trusted proxy that strips the header, and
keep port `48291` private — anyone who can reach it directly can impersonate
any user.
