# Invoice AI

AI-assisted supplier invoice processing for Indian SME manufacturers. The plan is in [docs/project-plan.md](docs/project-plan.md).

**Status:** Phase 1, Week 1 (foundation): auth, tenants, companies, per-company roles, audit log and tenant-isolation tests.

## Layout

| Path | What |
|---|---|
| `apps/backend` | Node.js + Express API (`/api/v1`) |
| `apps/frontend` | React + Vite + Tailwind SPA |
| `apps/ai-service` | Python FastAPI service (internal only) |
| `database/migrations` | Knex migrations |
| `infrastructure/` | Nginx and MySQL init config |

## Run everything in Docker

```powershell
Copy-Item .env.example .env   # then fill in the passwords and JWT_SECRET
docker compose up -d --build
```

The app is at http://localhost:8080. Migrations run automatically when the backend starts.

Create the first Ampitics super admin (once), then sign in and onboard a customer from **Tenants**:

```powershell
docker compose exec -e SUPER_ADMIN_EMAIL=you@ampitics.com -e SUPER_ADMIN_PASSWORD=<min-10-chars> backend node apps/backend/src/scripts/create-super-admin.js "Your Name"
```

## Local development

```powershell
docker compose up -d mysql
npm install
npm run migrate
npm run dev:backend    # http://localhost:4000
npm run dev:frontend   # http://localhost:5173 (proxies /api to the backend)
```

## On-premise releases

<!-- Aditya: pointer to the on-prem package added in Phase 2. -->
One-time: `npm run license:keygen -w apps/backend -- <secure-folder>` creates the licence signing key (keep the private key out of git) and the public key that ships in the images. Then:

- Build a release: `infrastructure/release.sh <version>` → `dist/release/invoice-ai-<version>/`
- Issue a customer licence: `npm run license:issue -w apps/backend -- --key <private.pem> --customer "Name" --expires YYYY-MM-DD --max-users N --max-companies N --out license.json`
- Customer install, backup, upgrade and rollback: [docs/deployment/on-premise.md](docs/deployment/on-premise.md)

## Tests

```powershell
npm test
```

Tests reset the database in `TEST_DATABASE_URL` (it drops all tables) and need the MySQL container running.

## Key rules

- Tenant-owned data is read and written only through `scoped()` in `apps/backend/src/database/scoped.js`.
- Company context comes from the `X-Company-Id` header and is checked against the user's access on the server.
- Every security-relevant change writes to `audit_logs` in the same transaction.
