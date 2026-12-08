# Aditya: internal AI/document service. Week 3 replaces the Week 2 stub with real extraction
# (QR, native text, Tesseract OCR, local LLM via Ollama); see extraction.py.
import hmac
import os

from fastapi import FastAPI, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from .document import UnreadableDocument
from .extraction import LlmUnavailable, extract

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
    # Aditya: OCR and the LLM call block for seconds to minutes, so they run off the event loop.
    # 422 = this document can't be read (retrying won't help); 503 = the model is down (retry later).
    try:
        return await run_in_threadpool(extract, body)
    except UnreadableDocument as err:
        raise HTTPException(status_code=422, detail=str(err)) from err
    except LlmUnavailable as err:
        raise HTTPException(status_code=503, detail=str(err)) from err
