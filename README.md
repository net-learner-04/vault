# Vault

A self-hosted private cloud drive with a Windows 98 UI

[Icon source](https://win98icons.alexmeub.com/)

---

## Features

- Upload files and folders, pause large transfers, retry failures and download selections as ZIP archives.
- Preview images, audio, video, PDF and plain text. Image thumbnails load on demand.
- Use Ctrl+A/C/X/V, F2 and Delete, drag a selection onto a folder or open Properties.
- Manage sharing, per-user storage, upload limits, account approvals and trash retention.
- Review the latest 100 activity entries in Admin. Entries expire after 90 days.

---

## Prerequisites

1. A **DuckDNS** domain + token (e.g. `vault.duckdns.org`)
2. **Port forwarding** on your router: 80, 443 → server IP
3. Docker + Docker Compose installed on the server

---

## Install (Rocky Linux)

```bash
# 1) Install Docker CE (Rocky 9's dnf "docker" is Podman, so use the official repo)
sudo dnf install -y dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
sudo systemctl enable --now docker

# 2) Clone
cd ~
git clone https://github.com/net-learner-04/vault.git
cd vault

# 3) Configure
cp .env.example .env
nano .env        # fill in the values from the table below

# 4) Run
docker compose up -d --build
```

Access: `https://vault.duckdns.org`

Admin login: `ADMIN_EMAIL` + `ADMIN_PASSWORD` from `.env`

---

## .env settings

Copy `.env.example` and fill in the values.

| Variable | Required | Description |
|----------|----------|-------------|
| `SECRET_KEY` | ✅ | Private key material for shared links (`openssl rand -hex 32`) |
| `RECOVERY_KEY` | ⚠️ | Recovery key for password reset (falls back to `SECRET_KEY`) |
| `ADMIN_PASSWORD` | ✅ | Initial admin password (up to 72 UTF-8 bytes) |
| `ADMIN_EMAIL` | ✅ | Admin login email |
| `DATABASE_URL` | ✅ | Keep `sqlite:////data/vault.db` for Docker |
| `UPLOAD_DIR` | ✅ | Host upload directory. Defaults to `./data` in the project root. |
| `COMPOSE_FILE` and `COMPOSE_PATH_SEPARATOR` | ✅ | Keep the sample values to mount the host directory at `/data/uploads` in Docker. |
| `SENDGRID_API_KEY` | ❌ | For password-reset emails (optional) |
| `MAIL_FROM` | ❌ | Sender email |
| `DUCKDNS_DOMAIN` | ✅ | e.g. `vault.duckdns.org` |
| `DUCKDNS_SUBDOMAINS` | ✅ | e.g. `vault` |
| `DUCKDNS_TOKEN` | ✅ | DuckDNS token |
| `TZ` | ❌ | Timezone (e.g. `Asia/Seoul`) |

---

## Upload storage

New installations using `.env.example` store uploads and trash under `./data`.
Use `docker compose` from the project root so it loads both Compose files.
SQLite remains in the `vault_data` volume. When running Python directly, relative
upload paths resolve from the directory containing `config.py`.

### Move existing Docker uploads to the project directory

Existing installations without the Compose override keep their original volume.
Back up the volume and `.env` first. After pulling the update, run these commands
from the original project directory **before** changing `.env`. Start with a new
`data` directory. Stop if any step fails.

```bash
mkdir -m 700 ./data
docker compose stop vault
docker cp "$(docker compose ps -aq vault):/data/uploads/." ./data/
```

Verify the copied files, including any `_trash` directory. Set these entries
in the existing `.env` and preserve all other settings.

```dotenv
UPLOAD_DIR=./data
COMPOSE_PATH_SEPARATOR=:
COMPOSE_FILE=docker-compose.yml:docker-compose.uploads.yml
```

Run `docker compose config --quiet` and `docker compose up -d --build`.
Verify that an existing file downloads and a new upload appears in `./data`.
The original volume copy is hidden by the mount and stops receiving updates.
Keep the volume because it still contains the live database.

## Update

Use the existing Compose project directory. Before updating, stop writes and make a
restorable backup of the entire `vault_data` volume, the host upload directory
if mounted, and your private `.env`. Keep the original SECRET_KEY and RECOVERY_KEY. Changing
them can break links or password recovery. Example secrets are rejected. If you
used an example key, plan a recovery-key migration before updating.

```bash
cd ~/vault
git pull --ff-only origin main
docker compose up -d --build
docker compose ps
```

The first startup adds database tables, columns and indexes. Sign in again after
updating. Restore a matched pre-upgrade backup if you roll back to old code.
Old releases cannot read newly written authenticated files.

## Operating notes

- Use HTTPS through Caddy. The web UI uses an HttpOnly session cookie. Plain HTTP
  is supported for localhost development. Keep one application process per storage
  directory. Transfer state, reset codes, rate limits and file locks are process-local.
  Clients behind the same proxy may share request limits.
- Large files are uploaded in 4 MiB parts. Pause takes effect between parts.
  Keep the tab open and resume within one hour. Restarting the application or
  leaving the page discards progress. Allow temporary disk space for staging and
  final encryption. Folder selection transfers files and their relative paths.
- Storage quotas count active file bytes. Trash and temporary transfers still use
  disk space. Cleanup runs on startup and hourly, with a default retention of 30
  days. Trash with unknown contents needs manual review. Moving files to trash
  or replacing them revokes their share links.
- Each account has a file key wrapped for password login and server-side recovery.
  Anyone with database access and the recovery secret can recover file keys.
  New files use authenticated encryption. Existing CTR files stay readable and
  retain their original format until replaced. Back up keys separately.
- External API clients can use the opaque bearer token returned by form login
  without the browser header. Session tokens in URLs are no longer accepted.
  Send reset requests as JSON with an email field. API docs are disabled.
- Run the isolated backend tests with `python -B -m unittest discover -s tests -v`.

---

## Common commands

```bash
docker compose ps        # status
docker compose logs -f   # logs
docker compose down      # stop
docker compose up -d     # start
```

---

## Project structure (brief)

```
vault/
├── main.py           # entry point
├── users.py          # account API
├── files.py          # file API
├── uploads.py        # encrypted transfers
├── trash.py          # folder recovery and retention
├── storage.py        # file transactions and quotas
├── admin.py          # admin API
├── crypto.py         # file encryption
├── frontend/         # HTML/CSS/JS (Windows 98 theme)
│   └── icon/         # icons
├── docker-compose.yml
├── Caddyfile         # automatic HTTPS
└── .env.example
```
