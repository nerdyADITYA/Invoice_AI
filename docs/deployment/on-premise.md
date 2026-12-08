# Invoice AI — On-Premise Installation

<!-- Aditya: install, operate, upgrade and roll back guide for on-prem customers; shipped as README.md in each release package. -->

Invoice AI runs as eight Docker containers on one Linux server: web (Nginx + app), backend API, background worker, AI service (reads invoices with OCR and a local AI model), Ollama (runs that model), MySQL, Redis (job queue) and ClamAV (scans every uploaded file for malware). Invoices are read entirely on your server; no document is sent to an outside AI provider. Everything is in this folder; nothing needs internet access unless you pull images from a registry.

ClamAV updates its virus signatures from the internet. On a server with no internet access it keeps using the signatures bundled in the release, which get older over time; allow outbound access to `database.clamav.net` if you can. ClamAV also needs about 2–3 GB of memory on its own, and takes a few minutes after each start before uploads are accepted.

## 1. Server requirements

| | Minimum | Recommended |
|---|---|---|
| OS | 64-bit Linux (Ubuntu 22.04/24.04, RHEL 9) | same |
| CPU | 4 cores | 8 cores |
| Memory | 16 GB (ClamAV 2–3 GB, AI model about 6 GB) | 32 GB |
| Disk | 100 GB SSD | 250 GB SSD, plus separate backup storage |
| Software | Docker Engine 24+ with the Compose plugin | same |

Without a GPU, the AI model takes roughly 1–3 minutes per invoice on an 8-core CPU (measured on a development laptop). Invoices queue up and are read one after another, so a large batch takes a while. An NVIDIA GPU makes this much faster; GPU sizing will be published after the pilot benchmark.

Disk: allow an extra 10 GB for the AI model.

Open ports 80 and 443 (or the ports set in `.env`) to users' computers. MySQL is never exposed.

## 2. Install

1. Copy the release folder (e.g. `invoice-ai-0.1.0/`) to the server, e.g. `/opt/invoice-ai`.
2. Load the images (offline install):
   ```bash
   docker load -i images.tar
   ```
3. Create the settings file and fill in every value:
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```
4. Put the licence file from Ampitics next to `docker-compose.yml`, named `license.json`.
5. Add an HTTPS certificate as `certs/server.crt` and `certs/server.key` (from your company CA, or self-signed for a trial):
   ```bash
   mkdir -p certs
   openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=invoice-ai.yourcompany.local" \
     -keyout certs/server.key -out certs/server.crt
   ```
6. Load the AI model into the `ollama` container (once; it is kept across upgrades in the `ollama-models` volume).
   With internet access on the server:
   ```bash
   docker compose up -d ollama
   docker compose exec ollama ollama pull qwen2.5:7b
   ```
   Offline: on any machine with internet run `ollama pull qwen2.5:7b`, copy its `~/.ollama/models` folder to the server as `./ollama-models`, then:
   ```bash
   docker compose run --rm --no-deps -v "$PWD/ollama-models:/import:ro" --entrypoint sh ollama -c 'cp -r /import/. /root/.ollama/models/'
   ```
   Until the model is loaded, uploads are accepted but stay "Queued" and then show "Failed" with a retry button.
7. Start and wait for all health checks:
   ```bash
   docker compose up -d --wait
   ```
8. Create the first administrator account (Ampitics does this during onboarding):
   ```bash
   docker compose exec -e SUPER_ADMIN_EMAIL=admin@yourcompany.com -e SUPER_ADMIN_PASSWORD='<at least 10 characters>' \
     backend node apps/backend/src/scripts/create-super-admin.js "Full Name"
   ```
9. Open `https://<server-name>` and sign in.

HTTPS is required: sign-in does not survive a page reload over plain HTTP.

## 3. Licence

The backend checks `license.json` at start-up and will not start if it is missing, altered or signed by someone other than Ampitics. It limits the number of active users and companies. After the expiry date the application stops accepting requests (your data is kept) until a renewed licence is installed:

```bash
cp new-license.json license.json
docker compose restart backend
```

## 4. Backups

```bash
./backup.sh
```

Takes a consistent backup without downtime: the database into `backups/invoice-ai-<version>-<date>-<time>.sql.gz` and the uploaded invoice documents into a matching `.documents.tar.gz`. Keep both files together. It deletes backups older than `BACKUP_KEEP_DAYS`. The documents file holds every invoice ever uploaded, so it grows over time; check the backup disk has room. Run it daily from cron and copy `backups/` to another machine:

```cron
30 1 * * * cd /opt/invoice-ai && ./backup.sh >> backups/backup.log 2>&1
```

Restore (replaces all current data; a safety backup of the current data is taken first and you must type `RESTORE` to confirm):

```bash
./restore.sh backups/invoice-ai-0.1.0-20270115-013000.sql.gz
```

Test a restore at least once a quarter, ideally on a spare machine.

## 5. Upgrade

Each release is a new folder with a new version number. From your **existing** install folder:

```bash
./upgrade.sh 0.2.0 /path/to/invoice-ai-0.2.0/images.tar
```

This backs up the database, switches `VERSION` in `.env`, loads the new images, starts them and waits for health checks. Database changes are applied automatically on start. If you pull images from a registry instead, leave out the `images.tar` argument.

Also copy over any changed files from the new release folder (`docker-compose.yml`, `nginx-tls.conf.template`, the `.sh` scripts); the release notes say when this is needed.

## 6. Roll back

If an upgrade fails or misbehaves, roll back using the backup it printed:

```bash
./rollback.sh backups/invoice-ai-0.1.0-20270115-140210.sql.gz
```

This restores that backup and starts the release it was taken with. Data entered after the upgrade is lost (it remains in the safety backup `restore.sh` takes first).

## 7. Operations

| Task | Command |
|---|---|
| Status and health | `docker compose ps` |
| Logs (last hour) | `docker compose logs --since 1h backend` |
| Restart | `docker compose restart` |
| Stop / start | `docker compose down` / `docker compose up -d --wait` |

Container logs rotate automatically (5 × 10 MB per container). `docker compose down -v` **deletes the database** — never use `-v` unless you mean to.
