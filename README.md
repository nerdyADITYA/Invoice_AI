# Invoice AI — Sandbox

AI-assisted supplier invoice processing for Indian SME manufacturers. The full product plan is in [docs/project-plan.md](docs/project-plan.md).

**Status:** Stateless in-browser sandbox — no accounts, database, or file storage. Uploaded invoices are scanned and read in memory, validated against Indian GST rules, reviewed side-by-side with bounding-box highlighting, and exported to Excel.

## Layout

| Path | What |
|---|---|
| `apps/backend` | Stateless Node.js + Express API (`/api/v1/sandbox/*`, `/api/v1/health`) |
| `apps/frontend` | React + Vite + Tailwind SPA (Indigo & Marigold theme, in-tab memory store, 12 synthetic samples) |
| `apps/ai-service` | Python FastAPI service (deterministic fast-path for digital PDFs + Tesseract OCR + local Ollama LLM) |
| `eval/` | Extraction accuracy & latency evaluation harness (`eval/score.py`) |
| `infrastructure/` | Nginx reverse proxy and on-premise release scripts |

## Run everything in Docker

```powershell
Copy-Item .env.example .env   # then set AI_SERVICE_TOKEN (min 32 random chars)
ollama pull qwen2.5:3b        # local model used for scanned PDFs and photos
docker compose up -d --build
```

Open **http://localhost:8080**. Digital GST PDFs process in **< 1 second** via the deterministic fast-path; scanned PDFs and phone photos run local Tesseract OCR + Ollama.

## Local development

```powershell
docker compose up -d clamav ai-service
npm install
npm run dev:backend    # http://localhost:4000
npm run dev:frontend   # http://localhost:5173 (proxies /api to the backend)
```

## Tests

```powershell
npm test               # backend unit & sandbox API tests (no database required)
npm run build          # frontend production build
```

AI service unit tests (inside Docker):

```powershell
docker compose run --rm --no-deps -v "${PWD}/apps/ai-service/tests:/app/tests" ai-service python -m unittest discover tests
```

## Key rules

- Nothing uploaded is persisted to disk or a database; Nginx, the backend, and the AI service process files strictly in memory.
- Every upload is verified by magic bytes (`PDF`, `JPG`, `PNG`) and scanned with ClamAV (unless `MALWARE_SCAN=disabled` for local dev).
- Extraction never invents or infers unprinted fields; deterministic rules validate GSTINs, tax types, arithmetic, and duplicates.
