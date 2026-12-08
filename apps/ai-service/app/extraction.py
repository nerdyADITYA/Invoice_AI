# Aditya: Week 3 extraction pipeline. Read the document (QR / native text / OCR), ask the local LLM for
# the fixed schema, override with QR values, then find each value in the page words to attach a page and
# box. Confidence is NOT decided here: the backend computes it from checks (plan module 4, "Confidence").
import json
import os
import re
import time
import urllib.request
from datetime import date

from .document import Word, read_document, UnreadableDocument
from .schema import InvoiceExtraction, from_llm, llm_schema

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://host.docker.internal:11434").rstrip("/")
LLM_MODEL = os.environ.get("LLM_MODEL", "qwen2.5:7b")
LLM_TIMEOUT_S = int(os.environ.get("LLM_TIMEOUT_S", "600"))
PROMPT_VERSION = "v2"  # v2: every field required (see schema.llm_schema)
# shortcut: long documents are cut to fit the model context; chunk per page if multi-page eval accuracy suffers.
MAX_PROMPT_CHARS = 24_000
NUM_CTX = 8192

SYSTEM_PROMPT = """You extract data from Indian GST purchase invoices, credit notes and debit notes.
Return JSON that matches the given schema. Rules:
- Fill every field whose value is printed on the document, including names, addresses, GSTINs and all totals.
- Copy values exactly as printed; never guess. Use "" (text) or 0 (numbers) when the document does not show it.
- Dates as YYYY-MM-DD. Amounts and quantities as plain numbers (no currency symbols or thousands separators).
- GSTIN is 15 characters, e.g. 27AAPFU0939F1ZV. The supplier issues the invoice; the buyer is billed.
- gst_rate is the percentage (18 for 18%). Use one line_items entry per item row; skip subtotal and tax rows.
- document_type: "credit_note" or "debit_note" only when the document says so, otherwise "invoice"."""

DATE_FIELDS = {"invoice_date", "due_date", "ack_date"}


class LlmUnavailable(Exception):
    pass


def call_llm(text: str) -> tuple[InvoiceExtraction, dict]:
    body = json.dumps({
        "model": LLM_MODEL,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": text[:MAX_PROMPT_CHARS]}],
        "format": llm_schema(),
        "stream": False,
        "options": {"temperature": 0, "num_ctx": NUM_CTX},
    }).encode()
    request = urllib.request.Request(f"{OLLAMA_URL}/api/chat", data=body, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=LLM_TIMEOUT_S) as res:
            reply = json.load(res)
    except OSError as err:
        raise LlmUnavailable(f"LLM call failed: {err}") from err
    usage = {"inputTokens": reply.get("prompt_eval_count", 0), "outputTokens": reply.get("eval_count", 0), "llmMs": round(reply.get("total_duration", 0) / 1e6)}
    return from_llm(reply["message"]["content"]), usage


def extract(data: bytes) -> dict:
    started = time.monotonic()
    doc = read_document(data)
    text = "\n".join(f"--- Page {p.number} ---\n{p.text}" for p in doc.pages)
    if not any(p.text.strip() for p in doc.pages):
        raise UnreadableDocument("No text could be read from the document")
    parsed, usage = call_llm(text)
    values = parsed.model_dump()
    qr = doc.qr or {}
    words = [w for p in doc.pages for w in p.words]
    methods = {p.number: p.method for p in doc.pages}
    default_source = "text" if set(methods.values()) == {"text"} else "ocr+llm"

    def field(name, value, from_qr=False):
        if isinstance(value, str):
            value = value.strip() or None
            if value and name.endswith("_gstin"):
                value = re.sub(r"\s", "", value).upper()
        word = locate(name, value, words)
        source = "qr" if from_qr else ("text" if word and methods[word.page] == "text" else "ocr+llm") if word else default_source
        return {"value": value, "source": source if value is not None else None, "page": word.page if word else None, "bbox": [round(c, 4) for c in word.bbox] if word else None}

    header = {name: field(name, qr.get(name, value), name in qr) for name, value in values.items() if name != "line_items"}
    line_items = [{name: field(name, value) for name, value in item.items()} for item in values["line_items"]]
    return {
        "engine": {"text": sorted(set(methods.values())), "llm": "ollama", "model": LLM_MODEL, "promptVersion": PROMPT_VERSION},
        "pageCount": doc.page_count,
        "pagesRead": len(doc.pages),
        "qrFound": bool(qr),
        "header": header,
        "lineItems": line_items,
        "usage": {**usage, "durationMs": round((time.monotonic() - started) * 1000)},
    }


def _norm(s: str) -> str:
    return re.sub(r"[^0-9a-z]", "", s.lower())


def _number(s: str) -> float | None:
    cleaned = re.sub(r"^(₹|rs\.?|inr)", "", s.lower().strip().strip("()")).replace(",", "").rstrip("-/").strip()
    return float(cleaned) if re.fullmatch(r"-?\d+(\.\d+)?", cleaned) else None


def _date_variants(value: str) -> list[str]:
    try:
        d = date.fromisoformat(value)
    except ValueError:
        return [value]
    formats = ["%d/%m/%Y", "%d-%b-%Y", "%d %B %Y", "%d/%m/%y", "%d-%b-%y", "%Y-%m-%d"]
    return [d.strftime(f) for f in formats] + [f"{d.day}/{d.month}/{d.year}"]


def locate(name: str, value, words: list[Word]) -> Word | None:
    """First word run on the page that matches the value; returns a merged Word with the union box."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        # Tiny numbers (qty 1, 18%) appear everywhere on a page, so a match would prove nothing.
        if len(re.sub(r"\D", "", f"{value:g}")) < 3:
            return None
        return next((w for w in words if (n := _number(w.text)) is not None and abs(n - value) < 0.005), None)
    for candidate in _date_variants(value) if name in DATE_FIELDS else [value]:
        target = _norm(candidate)
        if not target:
            continue
        if len(target) < 3:  # short values (units like "MT", "KG") must be a whole word, not part of one
            if word := next((w for w in words if _norm(w.text) == target), None):
                return Word(candidate, word.page, word.bbox)
            continue
        for i, start in enumerate(words):
            acc, box = "", start.bbox
            for w in words[i:]:
                if w.page != start.page:
                    break
                acc += _norm(w.text)
                box = (min(box[0], w.bbox[0]), min(box[1], w.bbox[1]), max(box[2], w.bbox[2]), max(box[3], w.bbox[3]))
                if len(acc) >= len(target):
                    if target in acc:
                        return Word(candidate, start.page, box)
                    break
    return None
