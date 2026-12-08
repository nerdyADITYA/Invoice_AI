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


def llm_schema() -> dict:
    """Aditya: the schema sent to the LLM has every field required and non-nullable. With nullable
    fields the local 7B model skipped names, GSTINs and totals that were plainly on the page; forcing a
    value fixed that. The model writes "" or 0 for absent fields, which from_llm() turns back into null."""
    schema = InvoiceExtraction.model_json_schema()
    for props in (schema["properties"], schema["$defs"]["LineItem"]["properties"]):
        for name, prop in props.items():
            if "anyOf" in prop:
                props[name] = next(p for p in prop["anyOf"] if p.get("type") != "null")
            props[name].pop("default", None)
    schema["required"] = list(schema["properties"])
    for name in LLM_SKIPPED_LINE_FIELDS:
        del schema["$defs"]["LineItem"]["properties"][name]
    schema["$defs"]["LineItem"]["required"] = list(schema["$defs"]["LineItem"]["properties"])
    return schema


def from_llm(raw: str) -> InvoiceExtraction:
    # 0 and "" mean "not on the document"; for amounts, an absent value and zero are the same thing.
    def clean(obj: dict) -> dict:
        return {k: (None if v == "" or (v == 0 and not isinstance(v, bool)) else v) for k, v in obj.items()}
    data = json.loads(raw)
    data["line_items"] = [clean(item) for item in data.get("line_items", [])]
    return InvoiceExtraction.model_validate(clean(data))
