# Aditya: AI service image; only reachable on the internal Docker network (no published port).
FROM python:3.12-slim
# Aditya: Tesseract (English data included) for OCR of scanned PDFs and photos — runs locally, nothing leaves the box.
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
USER nobody
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
