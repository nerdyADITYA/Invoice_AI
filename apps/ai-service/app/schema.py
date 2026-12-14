# Aditya: the fixed extraction schema (plan module 4, "Extraction fields"). The same model is sent to
# the LLM as its JSON output format and used to validate what comes back, so the two never drift.
import json
from typing import Literal

from pydantic import BaseModel


class LineItem(BaseModel):
    description: str | None = None
    hsn_sac: str | None = None
    quantity: float | None = None
    unit: str | None = None
    rate: float | None = None
    discount: float | None = None
    taxable_value: float | None = None
    gst_rate: float | None = None
    cgst: float | None = None
    sgst: float | None = None
    igst: float | None = None
    cess: float | None = None
    total: float | None = None


class InvoiceExtraction(BaseModel):
    document_type: Literal["invoice", "credit_note", "debit_note"] | None = None
    irn: str | None = None
    ack_number: str | None = None
    ack_date: str | None = None
    reverse_charge: bool | None = None
    original_invoice_number: str | None = None
    supplier_name: str | None = None
    supplier_gstin: str | None = None
    supplier_address: str | None = None
    supplier_state: str | None = None
    buyer_name: str | None = None
    buyer_gstin: str | None = None
    buyer_address: str | None = None
    place_of_supply: str | None = None
    invoice_number: str | None = None
    invoice_date: str | None = None
    due_date: str | None = None
    po_number: str | None = None
    payment_terms: str | None = None
    currency: str | None = None
    subtotal: float | None = None
    discount: float | None = None
    taxable_amount: float | None = None
    cgst: float | None = None
    sgst: float | None = None
    igst: float | None = None
    cess: float | None = None
    other_charges: float | None = None
    tcs: float | None = None
    round_off: float | None = None
    grand_total: float | None = None
    amount_in_words: str | None = None
    line_items: list[LineItem] = []


# Aditya: line fields the model is not asked for. Writing the answer is ~90% of extraction time on CPU, and these
# amounts are read from the item's printed row instead (extraction.repair_line), which is also more reliable.
LLM_SKIPPED_LINE_FIELDS = ("cgst", "sgst", "igst", "cess", "total")
# Verbose header fields not needed by validation/eval; skipping them cuts ~100-130 output tokens (~20-30s on CPU)
# without adding optional-key GBNF grammar overhead. supplier_state is derived deterministically from supplier_gstin.
LLM_SKIPPED_HEADER_FIELDS = ("supplier_address", "buyer_address", "payment_terms", "supplier_state", "subtotal", "discount")


# Aditya: speed plan step 2 — shorter names for the keys the model writes (every key is repeated for every line
# item, and the model's output is most of the extraction time). Ollama gives the model only these names, not
# descriptions, so they stay abbreviations an Indian invoice itself uses (qty, hsn, inv_no), never single letters.
SHORT_KEYS = {
    "document_type": "doc_type", "ack_number": "ack_no", "original_invoice_number": "orig_inv_no",
    "supplier_name": "supplier", "supplier_address": "supplier_addr", "buyer_name": "buyer", "buyer_address": "buyer_addr",
    "invoice_number": "inv_no", "invoice_date": "inv_date", "po_number": "po_no", "payment_terms": "terms",
    "taxable_amount": "taxable", "other_charges": "other", "amount_in_words": "in_words", "line_items": "lines",
    # line items
    "description": "desc", "hsn_sac": "hsn", "quantity": "qty", "taxable_value": "taxable", "gst_rate": "gst_pct",
}
# Aditya: speed plan step 3 — keep OPTIONAL_FIELDS small (<= 7 keys); adding 15+ optional keys to Ollama's
# structured JSON schema causes llama.cpp's GBNF grammar compiler to stall for 100+ seconds on CPU.
# Verbose fields we pre-extract (amount_in_words, QR fields) are omitted from properties directly instead.
OPTIONAL_FIELDS = ("irn", "ack_number", "ack_date", "original_invoice_number", "cess", "other_charges", "tcs")
OPTIONAL_LINE_FIELDS = ("discount",)


def _clean_fields(obj: dict, names: dict) -> dict:
    # 0 and "" mean "not on the document"; for amounts, an absent value and zero are the same thing.
    return {names.get(k, k): (None if v == "" or (v == 0 and not isinstance(v, bool)) else v) for k, v in obj.items()}


def _prepare_properties(props: dict) -> dict:
    out = {}
    for name, prop in props.items():
        if "anyOf" in prop:
            prop = next(p for p in prop["anyOf"] if p.get("type") != "null")
        prop = dict(prop)
        prop.pop("default", None)
        out[name] = prop
    return out


def llm_schema(skip_header_fields: set[str] | None = None) -> dict:
    """Aditya: the schema sent to the LLM has every field required and non-nullable (except OPTIONAL_FIELDS).
    With nullable fields the local 7B model skipped names, GSTINs and totals that were plainly on the page;
    forcing a value fixed that. The model writes "" or 0 for absent fields, which from_llm() turns back into null."""
    skip = (skip_header_fields or set()) | set(LLM_SKIPPED_HEADER_FIELDS)
    schema = InvoiceExtraction.model_json_schema()
    line = schema["$defs"]["LineItem"]
    for name in LLM_SKIPPED_LINE_FIELDS:
        line["properties"].pop(name, None)
    for name in skip:
        schema["properties"].pop(name, None)
    schema["properties"] = _prepare_properties(schema["properties"])
    line["properties"] = _prepare_properties(line["properties"])
    line["required"] = [SHORT_KEYS.get(n, n) for n in line["properties"] if n not in OPTIONAL_LINE_FIELDS]
    line["properties"] = {SHORT_KEYS.get(n, n): p for n, p in line["properties"].items()}
    schema["required"] = [SHORT_KEYS.get(n, n) for n in schema["properties"] if n not in OPTIONAL_FIELDS]
    schema["properties"] = {SHORT_KEYS.get(n, n): p for n, p in schema["properties"].items()}
    return schema


def header_llm_schema(skip_header_fields: set[str] | None = None) -> dict:
    """Header-only schema for split extraction (omits line_items and any already-resolved fields)."""
    schema = llm_schema(skip_header_fields)
    schema["properties"].pop("lines", None)
    schema["required"] = [k for k in schema["required"] if k != "lines"]
    schema.pop("$defs", None)
    return schema


def lines_llm_schema() -> dict:
    """Line-items-only schema for split/batched extraction."""
    full = llm_schema()
    return {
        "type": "object",
        "$defs": full["$defs"],
        "properties": {"lines": full["properties"]["lines"]},
        "required": ["lines"],
    }


def from_llm(raw: str) -> InvoiceExtraction:
    long_header = {v: k for k, v in SHORT_KEYS.items() if k in InvoiceExtraction.model_fields}
    long_line = {v: k for k, v in SHORT_KEYS.items() if k in LineItem.model_fields}
    data = json.loads(raw)
    lines = data.pop("lines", data.pop("line_items", []))
    return InvoiceExtraction.model_validate({**_clean_fields(data, long_header), "line_items": [_clean_fields(item, long_line) for item in lines]})


def from_header_llm(raw: str) -> dict:
    long_header = {v: k for k, v in SHORT_KEYS.items() if k in InvoiceExtraction.model_fields}
    data = json.loads(raw)
    data.pop("lines", None)
    data.pop("line_items", None)
    return _clean_fields(data, long_header)


def from_lines_llm(raw: str) -> list[dict]:
    long_line = {v: k for k, v in SHORT_KEYS.items() if k in LineItem.model_fields}
    data = json.loads(raw)
    lines = data.get("lines", data.get("line_items", []))
    return [_clean_fields(item, long_line) for item in lines]
