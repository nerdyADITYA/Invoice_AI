# Aditya: Week 3 extraction pipeline. Read the document (QR / native text / OCR), ask the local LLM for
# the fixed schema, override with QR values, then find each value in the page words to attach a page and
# box. Confidence is NOT decided here: the backend computes it from checks (plan module 4, "Confidence").
import json
import os
import re
import time
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date

from .deterministic import try_deterministic_extract
from .document import Page, Word, read_document, UnreadableDocument
from .schema import InvoiceExtraction, from_header_llm, from_lines_llm, from_llm, header_llm_schema, lines_llm_schema, llm_schema

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://host.docker.internal:11434").rstrip("/")
LLM_MODEL = os.environ.get("LLM_MODEL", "qwen2.5:3b")
LLM_KEEP_ALIVE = os.environ.get("LLM_KEEP_ALIVE", "30m")
LLM_TIMEOUT_S = int(os.environ.get("LLM_TIMEOUT_S", "600"))
FAST_PATH = os.environ.get("FAST_PATH", "true").lower() in ("1", "true", "yes")
EXTRACTION_SPLIT = os.environ.get("EXTRACTION_SPLIT", "false").lower() in ("1", "true", "yes")
EXTRACTION_WORKERS = max(1, int(os.environ.get("EXTRACTION_WORKERS", "2")))
SPLIT_BATCH_ROWS = max(4, int(os.environ.get("SPLIT_BATCH_ROWS", "20")))
PROMPT_VERSION = "v6"  # v2: every field required; v3: visual layout order; v4: wrapped names; v5: short keys + optional rare fields; v6: split/batched extraction + token & CPU optimizations
# shortcut: long documents are cut to fit the model context; chunk per page if multi-page eval accuracy suffers.
MAX_PROMPT_CHARS = 24_000
NUM_CTX = int(os.environ.get("LLM_NUM_CTX", "4096"))
NUM_THREAD = int(os.environ.get("LLM_NUM_THREAD", "0"))  # 0 lets Ollama choose; set to physical cores to tune CPU speed

SYSTEM_PROMPT = """You extract data from Indian GST purchase invoices, credit notes and debit notes.
Return JSON that matches the given schema. Rules:
- Fill every field whose value is printed on the document, including names, addresses, GSTINs and all totals.
- Copy values exactly as printed; never guess. Use "" (text) or 0 (numbers) when the document does not show it.
- Dates as YYYY-MM-DD. Amounts and quantities as plain numbers (no currency symbols or thousands separators).
- GSTIN is 15 characters, e.g. 27AAPFU0939F1ZV. The supplier issues the invoice; the buyer is billed.
- Company names: copy every word, including suffixes such as Private Limited; a name may continue on the next line.
- gst_pct is the GST rate in percent (18 for 18%). Use one "lines" entry per item row; skip subtotal and tax rows.
- doc_type: "credit_note" or "debit_note" only when the document says so, otherwise "invoice".
- Write compact JSON on one line, without indentation."""

HEADER_SYSTEM_PROMPT = """You extract header and total fields from Indian GST purchase invoices, credit notes and debit notes.
Return JSON that matches the given schema. Rules:
- Fill every field whose value is printed on the document, including names, GSTINs and all totals.
- Copy values exactly as printed; never guess. Use "" (text) or 0 (numbers) when the document does not show it.
- Dates as YYYY-MM-DD. Amounts as plain numbers (no currency symbols or thousands separators).
- GSTIN is 15 characters, e.g. 27AAPFU0939F1ZV. The supplier issues the invoice; the buyer is billed.
- Company names: copy every word, including suffixes such as Private Limited; a name may continue on the next line.
- doc_type: "credit_note" or "debit_note" only when the document says so, otherwise "invoice".
- Write compact JSON on one line, without indentation."""

LINES_SYSTEM_PROMPT = """You extract line items from an Indian GST invoice table.
Return JSON that matches the given schema. Rules:
- Use one "lines" entry per item row; skip header, subtotal, tax summary and grand total rows.
- Copy values exactly as printed; never guess. Use "" (text) or 0 (numbers) when absent.
- Quantities, rates and amounts as plain numbers (no currency symbols or thousands separators).
- gst_pct is the GST rate in percent (18 for 18%).
- Write compact JSON on one line, without indentation."""

DATE_FIELDS = {"invoice_date", "due_date", "ack_date"}
GST_STATE_NAMES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
    "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
    "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
    "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
    "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
    "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}
_TABLE_HEADER_TERMS = re.compile(r"\b(hsn|sac|qty|quantity|rate|taxable|amount|description|particulars|unit|gst)\b", re.IGNORECASE)
_TABLE_FOOTER_TERMS = re.compile(r"\b(sub\s*total|taxable\s*(amount|value)|grand\s*total|total\s*(amount|tax|invoice)|amount\s*in\s*words|round\s*off|net\s*amount)\b", re.IGNORECASE)
_WORDS_LINE = re.compile(r"\b((?:indian\s+)?(?:rupees|inr)\s+[A-Za-z][A-Za-z0-9,\-\s]+?\bonly)\b", re.IGNORECASE)


class LlmUnavailable(Exception):
    pass


def extract_amount_in_words(text: str) -> str | None:
    """Deterministically pull 'Rupees ... Only' / 'INR ... Only' from layout text so the LLM
    doesn't spend ~25 output tokens copying a long string verbatim."""
    for line in text.splitlines():
        # Collapse wide column padding before matching so a right-hand column doesn't bleed into the phrase.
        for segment in re.split(r"\s{4,}", line):
            match = _WORDS_LINE.search(segment.strip())
            if match:
                return " ".join(match.group(1).split())
    return None


def _ollama_chat(system_prompt: str, text: str, schema: dict) -> tuple[str, dict]:
    clipped = text[:MAX_PROMPT_CHARS]
    # Keep num_ctx constant across calls: changing num_ctx per request forces Ollama to reload the model (~60-140s on CPU).
    options: dict = {"temperature": 0, "num_ctx": NUM_CTX}
    if NUM_THREAD > 0:
        options["num_thread"] = NUM_THREAD
    body = json.dumps({
        "model": LLM_MODEL,
        "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": clipped}],
        "format": schema,
        "stream": False,
        "keep_alive": LLM_KEEP_ALIVE,
        "options": options,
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
    return reply["message"]["content"], usage


def split_document_text(pages: list[Page], max_batch_rows: int = SPLIT_BATCH_ROWS) -> tuple[str, list[str]]:
    """Split visual layout text into (header_and_totals_text, [line_item_batches]).
    Keeping the full words list intact in extract() preserves exact bounding-box lookup."""
    full_lines = [line for p in pages for line in (f"--- Page {p.number} ---", *p.text.splitlines())]
    header_idx = next((i for i, ln in enumerate(full_lines) if len(set(m.lower() for m in _TABLE_HEADER_TERMS.findall(ln))) >= 3), None)
    footer_idx = None
    if header_idx is not None:
        footer_idx = next((i for i in range(header_idx + 1, len(full_lines)) if _TABLE_FOOTER_TERMS.search(full_lines[i])), None)
    if header_idx is not None and footer_idx is not None and footer_idx > header_idx + 1:
        header_text = "\n".join(full_lines[: header_idx + 1] + full_lines[footer_idx:])
        table_header = full_lines[header_idx]
        item_rows = [ln for ln in full_lines[header_idx + 1 : footer_idx] if ln.strip()]
        if item_rows:
            batches = [
                "\n".join([table_header, *item_rows[i : i + max_batch_rows]])
                for i in range(0, len(item_rows), max_batch_rows)
            ]
            return header_text, batches
    full_text = "\n".join(full_lines)
    if len(pages) > 1:
        return full_text, [f"--- Page {p.number} ---\n{p.text}" for p in pages if p.text.strip()]
    return full_text, [full_text]


def call_llm(text: str, skip_header_fields: set[str] | None = None) -> tuple[InvoiceExtraction, dict]:
    raw, usage = _ollama_chat(SYSTEM_PROMPT, text, llm_schema(skip_header_fields))
    return from_llm(raw), usage


def call_llm_split(pages: list[Page], skip_header_fields: set[str] | None = None) -> tuple[InvoiceExtraction, dict]:
    """Run header extraction and line-item batch(es) concurrently against Ollama (requires OLLAMA_NUM_PARALLEL > 1 for parallel batching)."""
    started = time.monotonic()
    header_text, line_batches = split_document_text(pages)
    h_schema = header_llm_schema(skip_header_fields)
    l_schema = lines_llm_schema()
    workers = min(EXTRACTION_WORKERS, 1 + len(line_batches))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        header_future = pool.submit(_ollama_chat, HEADER_SYSTEM_PROMPT, header_text, h_schema)
        line_futures = [pool.submit(_ollama_chat, LINES_SYSTEM_PROMPT, batch, l_schema) for batch in line_batches]
        header_raw, header_usage = header_future.result()
        line_results = [f.result() for f in line_futures]

    header_data = from_header_llm(header_raw)
    line_items = [item for raw, _ in line_results for item in from_lines_llm(raw)]
    all_usages = [header_usage, *(u for _, u in line_results)]
    usage = {
        "inputTokens": sum(u["inputTokens"] for u in all_usages),
        "outputTokens": sum(u["outputTokens"] for u in all_usages),
        "llmMs": round((time.monotonic() - started) * 1000),
        "loadMs": max(u["loadMs"] for u in all_usages),
        "readMs": sum(u["readMs"] for u in all_usages),
        "writeMs": sum(u["writeMs"] for u in all_usages),
        "batches": len(all_usages),
    }
    return InvoiceExtraction.model_validate({**header_data, "line_items": line_items}), usage


def extract(data: bytes) -> dict:
    started = time.monotonic()
    doc = read_document(data)
    text = "\n".join(f"--- Page {p.number} ---\n{p.text}" for p in doc.pages)
    if not any(p.text.strip() for p in doc.pages):
        raise UnreadableDocument("No text could be read from the document")
    qr = doc.qr or {}
    fast = try_deterministic_extract(doc, text) if FAST_PATH else None
    if fast is not None:
        parsed = fast
        usage = {"inputTokens": 0, "outputTokens": 0, "llmMs": 0, "loadMs": 0, "readMs": 0, "writeMs": 0}
        llm_engine, llm_model_used = "deterministic", "fast-path"
    else:
        pre_extracted: dict = {}
        amount_words = extract_amount_in_words(text)
        if amount_words:
            pre_extracted["amount_in_words"] = amount_words
        skip_header = set(qr.keys()) | set(pre_extracted.keys())
        if EXTRACTION_SPLIT:
            parsed, usage = call_llm_split(doc.pages, skip_header_fields=skip_header)
        else:
            parsed, usage = call_llm(text, skip_header_fields=skip_header) if skip_header else call_llm(text)
        llm_engine, llm_model_used = "ollama", LLM_MODEL
    values = parsed.model_dump()
    if fast is None:
        for key, val in pre_extracted.items():
            if not values.get(key):
                values[key] = val
    if not values.get("currency"):
        values["currency"] = "INR"
    words = [w for p in doc.pages for w in p.words]
    repair_lines(values, words)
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
        "engine": {"text": sorted(set(methods.values())), "llm": llm_engine, "model": llm_model_used, "promptVersion": PROMPT_VERSION},
        "pageCount": doc.page_count,
        "pagesRead": len(doc.pages),
        "qrFound": bool(qr),
        "header": header,
        "lineItems": line_items,
        "usage": {**usage, "durationMs": round((time.monotonic() - started) * 1000)},
    }


def repair_lines(values: dict, words: list[Word]) -> None:
    """Aditya: row repairs for all line items (see repair_line), plus the checks that need every item at once."""
    items = values["line_items"]
    # Aditya: when two items claim the same HSN, only the one whose rate or amount is printed on that row is
    # repaired from it; the other's HSN is a misread (line 4 copying line 3's code) and its own values are kept.
    claims = Counter(_norm(item.get("hsn_sac") or "") for item in items)
    # Aditya: the header says whether tax is split CGST + SGST (intra-state) or IGST, so a line's printed tax
    # amount is filed under the same kind (a row showing 5,850 with "9%" is CGST, not IGST).
    intra = True if values.get("cgst") and not values.get("igst") else False if values.get("igst") and not values.get("cgst") else None
    for item in items:
        if claims[_norm(item.get("hsn_sac") or "")] > 1 and not _owns_row(item, words):
            continue
        repair_line(item, words, intra)
    # Aditya: the model sometimes writes a row twice in a row (line 3 again as line 4). An item identical to the
    # one before it is dropped when its HSN code is printed only once on the page, so it cannot be a real repeat.
    items[:] = [item for i, item in enumerate(items) if not (i and item == items[i - 1] and _row_numbers(item, words) is not None)]
    # Aditya: a single-line invoice whose row prints no tax amounts has the header taxes as its line taxes.
    if len(items) == 1 and not any(items[0].get(k) for k in ("cgst", "sgst", "igst")):
        items[0].update({k: values.get(k) for k in ("cgst", "sgst", "igst")})


def repair_line(item: dict, words: list[Word], intra: bool | None = None) -> None:
    """Aditya: the 7B model sometimes invents a line's rate or amount (9000 for a printed 7,950.00, or
    4,360 ÷ 9 as the rate) even when the row is in its input. Unless its quantity, rate and taxable value
    are all printed on the item's row, take the three numbers on that row that multiply out (left to right),
    e.g. 9.00 × 7,950.00 = 71,550.00."""
    # The row is found from its HSN code, or from its taxable value when the code repeats or is misread (see _row).
    found = _row(item, words)
    if found is None:
        return
    row, hsn_word = found
    numbers = _numbers(row, hsn_word)
    printed = lambda v: v is not None and any(abs(n - v) < 0.005 for n in numbers)  # noqa: E731
    q, r, t = (item.get(k) for k in ("quantity", "rate", "taxable_value"))
    # A discount column makes quantity × rate differ from the taxable value on purpose.
    # Aditya: also re-read when all three are printed but do not multiply out: the model put the row's HSN code
    # (also a printed number) in the quantity, e.g. quantity 4802 for "4802  50  REAM  238.00  11,900.00".
    consistent = None not in (q, r, t) and abs(q * r - t) <= 1
    if not item.get("discount") and not (consistent and all(printed(v) for v in (q, r, t))):
        triples = [(numbers[i], numbers[j], numbers[k], j) for i in range(len(numbers)) for j in range(i + 1, len(numbers)) for k in range(j + 1, len(numbers)) if abs(numbers[i] * numbers[j] - numbers[k]) <= 1]
        # Aditya: when all three are printed, the printed taxable value stays: only a quantity and rate that make
        # it up are taken, so a row the supplier really added up wrong is left for the checks to flag.
        if all(printed(v) for v in (q, r, t)):
            triples = [x for x in triples if abs(x[2] - t) < 0.005]
        if triples:
            # Largest amount first (rules out serial no. × qty = GST rate), then the leftmost rate.
            q2, r2, t2, _ = min(triples, key=lambda x: (-x[2], x[3]))
            item.update(quantity=q2, rate=r2, taxable_value=t2)
            # Aditya: the quantity it gave was the row's HSN code (a 4–8 digit code printed on the row), and the
            # HSN it gave is not on the row at all: the printed code goes back into hsn_sac.
            code = next((w.text for w in row if re.fullmatch(r"\d{4,8}", w.text) and q is not None and float(w.text) == q != q2), None)
            if code and not any(_norm(w.text) == _norm(item.get("hsn_sac") or "") for w in row):
                item["hsn_sac"] = code
    # Aditya: line tax amounts are not asked of the model (fewer tokens to write, see schema.LLM_SKIPPED_LINE_FIELDS)
    # and it used to copy the rate column into them (IGST 18 instead of 7,155.00). They are taken from the printed
    # row instead: CGST and SGST when the row shows half of taxable value × GST rate, otherwise IGST when it shows
    # the whole amount; the line total when the row shows taxable value + tax. Nothing is filled from a guess.
    rate, taxable = item.get("gst_rate"), item.get("taxable_value")
    if not (rate and taxable):
        return
    find = lambda want: next((n for n in numbers if abs(n - want) <= 1), None)  # noqa: E731
    tax = taxable * rate / 100
    # Aditya: intra (from the header) picks the tax kind; None keeps the old guess from the amounts alone.
    if intra is not False and (half := find(tax / 2)) is not None:
        item.update(cgst=half, sgst=half, igst=None)
    elif (whole := find(tax)) is not None:
        # An intra-state "whole" amount means the rate given was the per-component one (9% of CGST 9% + SGST 9%).
        item.update(cgst=whole, sgst=whole, igst=None) if intra else item.update(igst=whole, cgst=None, sgst=None)
    taxes = sum(item.get(k) or 0 for k in ("cgst", "sgst", "igst"))
    if taxes:
        item["total"] = find(taxable + taxes)


def _row_numbers(item: dict, words: list[Word]) -> list[float] | None:
    """Aditya: the positive numbers on the item's row (None when the row cannot be told apart, see _row).
    Moved out of repair_line so extract() can also check which item a row belongs to."""
    found = _row(item, words)
    return None if found is None else _numbers(*found)


def _numbers(row: list[Word], hsn_word: Word | None) -> list[float]:
    # The HSN code is left out: it is a label, not an amount (and 8 digits can multiply out by chance).
    return [n for w in row if w is not hsn_word and (n := _number(w.text)) is not None and n > 0]


def _row(item: dict, words: list[Word]) -> tuple[list[Word], Word | None] | None:
    """Aditya: the words on the item's row, left to right. Found from its HSN code when that is printed once.
    When the code repeats (two items with the same HSN) or is not on the page (misread), the row is the one
    printing the item's taxable value, if exactly one row does. Otherwise None: nothing is repaired.
    Returns the row and the item's HSN word on it (None when the code is not on the row)."""
    def row_of(anchor: Word) -> list[Word]:
        centre = (anchor.bbox[1] + anchor.bbox[3]) / 2
        return sorted((w for w in words if w.page == anchor.page and abs((w.bbox[1] + w.bbox[3]) / 2 - centre) < (anchor.bbox[3] - anchor.bbox[1]) / 2), key=lambda w: w.bbox[0])

    hsn = (item.get("hsn_sac") or "").strip()
    anchors = [w for w in words if hsn and len(hsn) >= 4 and _norm(w.text) == _norm(hsn)]
    taxable = item.get("taxable_value")
    is_taxable = lambda w: taxable is not None and (n := _number(w.text)) is not None and abs(n - taxable) < 0.005  # noqa: E731
    shows_taxable = lambda row: any(map(is_taxable, row))  # noqa: E731
    if len(anchors) == 1:
        rows = [row_of(anchors[0])]
    elif anchors:
        rows = [r for r in map(row_of, anchors) if shows_taxable(r)]
    else:
        rows = [row_of(w) for w in words if is_taxable(w)]
    distinct = {tuple(id(w) for w in r) for r in rows}
    if len(distinct) != 1:
        return None
    row = rows[0]
    return row, next((w for w in row if any(w is a for a in anchors)), None)


def _owns_row(item: dict, words: list[Word]) -> bool:
    # Aditya: the row printed for the item's HSN shows its rate or taxable value.
    numbers = _row_numbers(item, words) or []
    return any(v is not None and abs(n - v) < 0.005 for n in numbers for v in (item.get("rate"), item.get("taxable_value")))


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
