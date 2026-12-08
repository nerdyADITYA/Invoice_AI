# Aditya: internal AI/document service. Week 2 adds the extraction endpoint as a stub so the upload →
# queue → worker → AI service pipeline runs end to end; real OCR/LLM extraction replaces it in Week 3.
import hmac
import os

from fastapi import FastAPI, HTTPException, Request

# Shared secret with the worker. Refuse to start without one so the endpoint is never open.
SERVICE_TOKEN = os.environ.get("AI_SERVICE_TOKEN", "")
if len(SERVICE_TOKEN) < 32:
    raise RuntimeError("AI_SERVICE_TOKEN must be set to at least 32 characters")

MAX_BYTES = 25 * 1024 * 1024

app = FastAPI(title="Invoice AI - AI Service", docs_url=None, redoc_url=None, openapi_url=None)


def require_service_token(request: Request) -> None:
    supplied = request.headers.get("authorization", "").removeprefix("Bearer ")
    if not hmac.compare_digest(supplied.encode(), SERVICE_TOKEN.encode()):
        raise HTTPException(status_code=401, detail="Unauthorized")


@app.get("/internal/v1/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/internal/v1/extract-invoice")
async def extract_invoice(request: Request) -> dict:
    require_service_token(request)
    body = await request.body()
    if not body or len(body) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="Send the document bytes (max 25 MB) as the request body")
    return {"provider": "stub", "fields": {}}
