# Aditya: internal AI/document service. Week 1 is only the running service and health check;
# extraction endpoints (with service-to-service auth) arrive in Week 3.
from fastapi import FastAPI

app = FastAPI(title="Invoice AI - AI Service", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/internal/v1/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
