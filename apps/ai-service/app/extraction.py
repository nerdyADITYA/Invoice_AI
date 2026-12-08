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
PROMPT_VERSION = "v4"  # v2: every field required (see schema.llm_schema); v3: page text in visual layout order; v4 (Aditya): keep wrapped company names whole
# shortcut: long documents are cut to fit the model context; chunk per page if multi-page eval accuracy suffers.
MAX_PROMPT_CHARS = 24_000
NUM_CTX = 8192

SYSTEM_PROMPT = """You extract data from Indian GST purchase invoices, credit notes and debit notes.
Return JSON that matches the given schema. Rules:
- Fill every field whose value is printed on the document, including names, addresses, GSTINs and all totals.
- Copy values exactly as printed; never guess. Use "" (text) or 0 (numbers) when the document does not show it.
- Dates as YYYY-MM-DD. Amounts and quantities as plain numbers (no currency symbols or thousands separators).
- GSTIN is 15 characters, e.g. 27AAPFU0939F1ZV. The supplier issues the invoice; the buyer is billed.
- Company names: copy every word, including suffixes such as Private Limited; a name may continue on the next line.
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
    ms = lambda key: round(reply.get(key, 0) / 1e6)  # noqa: E731  Ollama reports nanoseconds
    # Aditya: load / read (prompt) / write (generation) split, to see which part a speed change affects.
    usage = {"inputTokens": reply.get("prompt_eval_count", 0), "outputTokens": reply.get("eval_count", 0), "llmMs": ms("total_duration"),
             "loadMs": ms("load_duration"), "readMs": ms("prompt_eval_duration"), "writeMs": ms("eval_duration")}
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
    for item in values["line_items"]:
        repair_line(item, words)
    for key in ("supplier_name", "buyer_name"):
        values[key] = complete_name(values[key], words)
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


def repair_line(item: dict, words: list[Word]) -> None:
    """Aditya: the 7B model sometimes invents a line's rate or amount (9000 for a printed 7,950.00, or
    4,360 ÷ 9 as the rate) even when the row is in its input. Unless its quantity, rate and taxable value
    are all printed on the item's row, take the three numbers on that row that multiply out (left to right),
    e.g. 9.00 × 7,950.00 = 71,550.00."""
    # The row is found from its HSN code; shortcut: skipped when the code repeats on the page (two rows with
    # the same HSN), anchor on the item's amount too if that proves common.
    hsn = (item.get("hsn_sac") or "").strip()
    anchors = [w for w in words if hsn and len(hsn) >= 4 and _norm(w.text) == _norm(hsn)]
    if len(anchors) != 1:
        return
    anchor = anchors[0]
    centre = (anchor.bbox[1] + anchor.bbox[3]) / 2
    row = sorted((w for w in words if w.page == anchor.page and abs((w.bbox[1] + w.bbox[3]) / 2 - centre) < (anchor.bbox[3] - anchor.bbox[1]) / 2), key=lambda w: w.bbox[0])
    numbers = [n for w in row if w is not anchor and (n := _number(w.text)) is not None and n > 0]
    printed = lambda v: v is not None and any(abs(n - v) < 0.005 for n in numbers)  # noqa: E731
    # A discount column makes quantity × rate differ from the taxable value on purpose.
    if not item.get("discount") and not all(printed(item.get(k)) for k in ("quantity", "rate", "taxable_value")):
        triples = [(numbers[i], numbers[j], numbers[k], j) for i in range(len(numbers)) for j in range(i + 1, len(numbers)) for k in range(j + 1, len(numbers)) if abs(numbers[i] * numbers[j] - numbers[k]) <= 1]
        if triples:
            # Largest amount first (rules out serial no. × qty = GST rate), then the leftmost rate.
            q, r, t, _ = min(triples, key=lambda x: (-x[2], x[3]))
            item.update(quantity=q, rate=r, taxable_value=t)
    # Aditya: line tax amounts are not asked of the model (fewer tokens to write, see schema.LLM_SKIPPED_LINE_FIELDS)
    # and it used to copy the rate column into them (IGST 18 instead of 7,155.00). They are taken from the printed
    # row instead: CGST and SGST when the row shows half of taxable value × GST rate, otherwise IGST when it shows
    # the whole amount; the line total when the row shows taxable value + tax. Nothing is filled from a guess.
    rate, taxable = item.get("gst_rate"), item.get("taxable_value")
    if not (rate and taxable):
        return
    find = lambda want: next((n for n in numbers if abs(n - want) <= 1), None)  # noqa: E731
    tax = taxable * rate / 100
    if (half := find(tax / 2)) is not None:
        item.update(cgst=half, sgst=half, igst=None)
    elif (whole := find(tax)) is not None:
        item.update(igst=whole, cgst=None, sgst=None)
    taxes = sum(item.get(k) or 0 for k in ("cgst", "sgst", "igst"))
    if taxes:
        item["total"] = find(taxable + taxes)


COMPANY_SUFFIX = re.compile(r"(private|pvt\.?)\s+(limited|ltd\.?)|limited|ltd\.?|llp", re.IGNORECASE)


def complete_name(name: str | None, words: list[Word]) -> str | None:
    """Aditya: a company name that wraps in its box ("CLEAN SOLAR POWER (TUMKUR)" / "PRIVATE LIMITED") reaches
    the model as two lines, and it keeps only the first. If the line right below the name starts at the same
    left edge with a short phrase ending in a company suffix, it is added back; anything else is left alone."""
    if not name or COMPANY_SUFFIX.fullmatch(name.split()[-1]):
        return name
    found = locate("name", name, words)
    if not found:
        return name
    # The located box can take in a label above the name ("Billed To:"), so the measures come from the words on
    # the box's bottom line only.
    last_line = [w for w in words if w.page == found.page and found.bbox[0] <= w.bbox[0] and w.bbox[2] <= found.bbox[2] + 1e-6 and abs(w.bbox[3] - found.bbox[3]) < 0.005]
    if not last_line:
        return name
    left, bottom = min(w.bbox[0] for w in last_line), found.bbox[3]
    height = min(w.bbox[3] - w.bbox[1] for w in last_line)
    below = sorted((w for w in words if w.page == found.page and bottom < (w.bbox[1] + w.bbox[3]) / 2 < bottom + 1.5 * height), key=lambda w: w.bbox[0])
    start = next((i for i, w in enumerate(below) if abs(w.bbox[0] - left) < 0.01), None)
    if start is None:
        return name
    phrase, previous = [], None
    for w in below[start:]:
        if previous and w.bbox[0] - previous.bbox[2] > 2 * (previous.bbox[2] - previous.bbox[0]) / max(len(previous.text), 1):
            break  # the next column of the box
        phrase.append(w.text)
        previous = w
    # A short continuation that ends the name ("(GULBARGA) PRIVATE LIMITED"); an address line is never added.
    suffix = " ".join(phrase)
    ends_name = len(phrase) <= 4 and re.search(rf"(^|\s)({COMPANY_SUFFIX.pattern})$", suffix, re.IGNORECASE)
    return f"{name} {suffix}" if ends_name else name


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
