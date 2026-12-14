# Deterministic fast-path parser for native-text Indian GST PDFs (< 1s offline).
# Uses word coordinates and visual layout text; returns None on scans or whenever
# required fields / consistency gates are not met so extraction.py falls back to Ollama.
import re
from datetime import datetime

from .document import ReadResult, Word
from .schema import InvoiceExtraction, LineItem

GSTIN_RE = re.compile(r"\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b")
DATE_RE = re.compile(r"(\d{1,2}[-/.](?:\d{1,2}|[A-Za-z]{3,9})[-/.]\d{2,4})")
HSN_RE = re.compile(r"^\d{4,8}$")
MONEY_RE = re.compile(r"^-?(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d+)?%?$", re.IGNORECASE)
WORDS_LINE_RE = re.compile(r"\b((?:indian\s+)?(?:rupees|inr)\s+[A-Za-z][A-Za-z0-9,\-\s]+?\bonly)\b", re.IGNORECASE)

GST_STATE_NAMES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
    "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
    "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
    "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
    "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
    "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
}


def _parse_number(text: str) -> float | None:
    cleaned = re.sub(r"^(₹|rs\.?|inr)", "", text.lower().strip().strip("()")).replace(",", "").rstrip("%-/\t ").strip()
    if not cleaned:
        return None
    return float(cleaned) if re.fullmatch(r"-?\d+(?:\.\d+)?", cleaned) else None


def _parse_date(text: str) -> str | None:
    m = DATE_RE.search(text)
    if not m:
        return None
    raw = m.group(1)
    for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%d-%b-%Y", "%d-%B-%Y", "%d/%b/%Y", "%d-%m-%y", "%d/%m/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(raw, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _group_rows(words: list[Word]) -> list[list[Word]]:
    """Group words on the same page into visual horizontal lines (top to bottom, left to right)."""
    rows: list[list[Word]] = []
    for w in sorted(words, key=lambda x: (x.page, (x.bbox[1] + x.bbox[3]) / 2, x.bbox[0])):
        cy = (w.bbox[1] + w.bbox[3]) / 2
        h = w.bbox[3] - w.bbox[1]
        if rows and rows[-1][0].page == w.page:
            first = rows[-1][0].bbox
            if abs(cy - (first[1] + first[3]) / 2) < max(h, first[3] - first[1]) * 0.55:
                rows[-1].append(w)
                continue
        rows.append([w])
    for row in rows:
        row.sort(key=lambda x: x.bbox[0])
    return rows


def _row_text(row: list[Word]) -> str:
    return " ".join(w.text for w in row)


def _row_y(row: list[Word]) -> float:
    return sum((w.bbox[1] + w.bbox[3]) / 2 for w in row) / len(row)


def _find_label_value(text: str, pattern: str) -> str | None:
    rx = re.compile(pattern, re.IGNORECASE)
    for line in text.splitlines():
        m = rx.search(line)
        if m:
            val = m.group(1).strip().strip(":").strip()
            if val:
                return val
    return None


def _extract_words_amount(text: str) -> str | None:
    for line in text.splitlines():
        for seg in re.split(r"\s{4,}", line):
            m = WORDS_LINE_RE.search(seg.strip())
            if m:
                return " ".join(m.group(1).split())
    return None


def _extract_supplier_name(text: str, words: list[Word], supplier_gstin: str | None) -> str | None:
    # 1. Signature block "For <Supplier Name>" is printed verbatim on almost every Indian GST invoice.
    for line in reversed(text.splitlines()):
        for seg in re.split(r"\s{4,}", line):
            m = re.fullmatch(r"For\s+([A-Za-z][A-Za-z0-9&.,'()/\-\s]{2,80})", seg.strip())
            if m and not re.search(r"\b(office|use|payment|receiver|authorised|signatory)\b", m.group(1), re.IGNORECASE):
                return " ".join(m.group(1).split())

    # 2. "From" label block on page 1.
    p1_rows = _group_rows([w for w in words if w.page == 1])
    for i, row in enumerate(p1_rows):
        for w in row:
            if w.text.rstrip(":").lower() == "from" and w.bbox[1] < 0.35:
                x0 = w.bbox[0]
                if i + 1 < len(p1_rows):
                    cand = [cw.text for cw in p1_rows[i + 1] if x0 - 0.02 <= cw.bbox[0] <= x0 + 0.32]
                    if cand:
                        return " ".join(cand)

    # 3. Line above supplier GSTIN in the same column.
    if supplier_gstin:
        g_word = next((w for w in words if w.page == 1 and supplier_gstin in w.text.upper()), None)
        if g_word:
            col_left = max(0.0, g_word.bbox[0] - 0.12)
            col_right = min(1.0, g_word.bbox[0] + 0.38)
            for row in p1_rows:
                if row[0].bbox[1] >= g_word.bbox[1] or row[0].bbox[1] < 0.04:
                    continue
                seg = [w.text for w in row if col_left <= w.bbox[0] <= col_right]
                joined = " ".join(seg).strip()
                if joined and not re.search(r"^(sample|tax\s*invoice|original|gstin|state|email)", joined, re.IGNORECASE):
                    return joined
    return None


def _extract_buyer_name(words: list[Word]) -> str | None:
    p1_rows = _group_rows([w for w in words if w.page == 1])
    for i, row in enumerate(p1_rows):
        for j, w in enumerate(row):
            pair = " ".join(x.text for x in row[j : j + 2]).lower()
            if pair.startswith(("billed to", "bill to")):
                x0 = w.bbox[0]
                # Stop before the next column (e.g. "Shipped To:" or "Invoice No:") on the same row.
                next_col_x = next((ow.bbox[0] - 0.01 for ow in row[j + 2 :] if ow.bbox[0] > x0 + 0.12 and ow.text.lower().startswith(("shipped", "invoice", "consignee"))), 0.55 if x0 < 0.45 else 1.0)
                if i + 1 < len(p1_rows):
                    cand_words = [cw for cw in p1_rows[i + 1] if x0 - 0.015 <= cw.bbox[0] < next_col_x]
                    if cand_words:
                        name = " ".join(cw.text for cw in cand_words)
                        # Strip inline address after "|" (e.g. "STYLENEST INDIA LIMITED | Old")
                        name = name.split("|")[0].strip()
                        return name
    return None


def _find_table_columns(rows: list[list[Word]]) -> tuple[int, int, dict[str, float]] | None:
    """Locate the line-item table header (may span 1-3 visual rows) and column x-centres."""
    for i, row in enumerate(rows):
        window = list(row)
        if i + 1 < len(rows) and rows[i + 1][0].page == row[0].page:
            window.extend(rows[i + 1])
        txt = _row_text(window).lower()
        row_txt = _row_text(row).lower()
        if ("hsn" in row_txt or "sac" in row_txt) and sum(k in txt for k in ("qty", "rate", "taxable", "amount", "description", "total")) >= 2:
            # Include up to 2 adjacent header sub-rows (e.g., Qty/Rate/Taxable, IGST / Rate % / Amount).
            header_end = i
            header_words = list(row)
            for k in (i + 1, i + 2, i + 3):
                if k >= len(rows) or rows[k][0].page != row[0].page:
                    break
                sub = _row_text(rows[k]).lower()
                if any(tok in sub for tok in ("qty", "rate", "taxable", "amount", "code", "cgst", "sgst", "igst", "utgst", "tax")) and not any(HSN_RE.fullmatch(w.text) for w in rows[k]):
                    header_words.extend(rows[k])
                    header_end = k
                else:
                    break
            # Also check 1 row above for CGST / SGST / IGST group headers.
            if i > 0 and rows[i - 1][0].page == row[0].page:
                above = _row_text(rows[i - 1]).lower()
                if any(tok in above for tok in ("cgst", "sgst", "igst")) and len(rows[i - 1]) <= 6:
                    header_words.extend(rows[i - 1])

            cols: dict[str, float] = {}
            xc = lambda w: (w.bbox[0] + w.bbox[2]) / 2  # noqa: E731
            for w in header_words:
                low = w.text.lower().strip(".:#")
                if low in ("hsn", "hsn/sac", "sac") and "hsn" not in cols:
                    cols["hsn"] = xc(w)
                elif low.startswith("qty") and "qty" not in cols:
                    cols["qty"] = xc(w)
                elif low == "unit" and "unit" not in cols:
                    cols["unit"] = xc(w)
                elif low == "rate" and "rate" not in cols:
                    cols["rate"] = xc(w)
                elif low.startswith("taxable") and "taxable" not in cols:
                    cols["taxable"] = xc(w)
                elif low in ("gst%", "gst") and "gst_rate" not in cols:
                    cols["gst_rate"] = xc(w)
                elif low == "cgst" and "cgst" not in cols:
                    cols["cgst"] = xc(w)
                elif low.startswith("sgst") and "sgst" not in cols:
                    cols["sgst"] = xc(w)
                elif low == "igst" and "igst" not in cols:
                    cols["igst"] = xc(w)
                elif low == "amount" and "amount" not in cols and xc(w) > cols.get("taxable", 0.5):
                    # Prefer rightmost Amount column as line total; IGST/CGST sub-header "Amount" sits under tax.
                    cols["amount"] = xc(w)
            # Capture rightmost Amount / Total column explicitly.
            right_amounts = [xc(w) for w in header_words if w.text.lower().strip(".:") in ("amount", "total") and xc(w) > 0.78]
            if right_amounts:
                cols["right_col"] = max(right_amounts)
            if "hsn" in cols and "rate" in cols and "taxable" in cols:
                return i, header_end, cols
    return None


def _parse_table_and_totals(rows: list[list[Word]], header_end: int, cols: dict[str, float], intra_hint: bool | None) -> tuple[list[LineItem], dict]:
    hsn_x = cols["hsn"]
    qty_x = cols.get("qty", hsn_x + 0.08)
    unit_x = cols.get("unit")
    rate_x = cols["rate"]
    taxable_x = cols["taxable"]
    gst_x = cols.get("gst_rate")

    # Find footer start (first row after header_end that looks like totals / amount in words / declaration).
    footer_start = len(rows)
    for idx in range(header_end + 1, len(rows)):
        rt = _row_text(rows[idx]).lower()
        if any(k in rt for k in ("amount in words", "taxable amount", "grand total", "total invoice amount", "declaration")):
            footer_start = idx
            break

    # Find anchor rows (rows containing an HSN/SAC 4-8 digit code near hsn_x).
    item_indices = []
    for idx in range(header_end + 1, footer_start):
        row = rows[idx]
        hsn_word = next((w for w in row if HSN_RE.fullmatch(w.text) and abs((w.bbox[0] + w.bbox[2]) / 2 - hsn_x) < 0.07), None)
        if hsn_word and any(_parse_number(w.text) is not None and w.bbox[0] > hsn_word.bbox[2] for w in row):
            item_indices.append((idx, hsn_word))

    # Check if there is an unlabeled summary row between the last item and footer_start (e.g. PayGURU totals row).
    summary_idx = None
    last_item_idx = item_indices[-1][0] if item_indices else header_end
    for idx in range(last_item_idx + 1, footer_start):
        row = rows[idx]
        nums = [w for w in row if _parse_number(w.text) is not None and w.bbox[0] > rate_x]
        has_text = any(re.search(r"[A-Za-z]{3,}", w.text) for w in row)
        if nums and not has_text:
            summary_idx = idx
            break

    # Extract each line item.
    items: list[LineItem] = []
    for pos, (idx, hsn_word) in enumerate(item_indices):
        row = rows[idx]
        # Collect description from the description column (between serial no. and hsn_x).
        desc_left = min((w.bbox[2] for w in row if re.fullmatch(r"\d{1,2}\.?", w.text) and w.bbox[0] < 0.12), default=0.04)
        desc_right = hsn_word.bbox[0] - 0.005

        # Include description lines immediately above (only if above this item and below previous item) and below.
        prev_bound = item_indices[pos - 1][0] + 1 if pos > 0 else header_end + 1
        next_bound = item_indices[pos + 1][0] if pos + 1 < len(item_indices) else (summary_idx or footer_start)
        desc_parts: list[str] = []
        # Lines on the anchor row itself first; if empty, look above then below.
        row_desc = " ".join(w.text for w in row if desc_left <= w.bbox[0] < desc_right and not re.fullmatch(r"\d{1,2}\.?", w.text)).strip()
        above_lines = []
        for k in range(prev_bound, idx):
            txt = " ".join(w.text for w in rows[k] if w.bbox[0] < desc_right).strip()
            # Skip wrapped serial-number lists from the previous item (e.g. "GK4679540, GK4679568, ...").
            if txt and not txt.lower().startswith(("serial no", "device serial")) and not re.fullmatch(r"[A-Z0-9,\s\[\]\"\-]+", txt):
                above_lines.append(txt)
        if row_desc:
            if above_lines and pos > 0:
                desc_parts.append(above_lines[-1])
            desc_parts.append(row_desc)
        elif above_lines:
            # Take the line(s) closest to this row (not leftover lines from the previous item).
            desc_parts.extend(above_lines[-1:] if pos > 0 else above_lines[:2])
        else:
            for k in range(idx + 1, min(idx + 3, next_bound)):
                txt = " ".join(w.text for w in rows[k] if w.bbox[0] < desc_right).strip()
                if txt and not txt.lower().startswith(("serial no", "device serial")):
                    desc_parts.append(txt)
                    break

        description = " ".join(desc_parts).strip() or None

        # Numeric cells to the right of HSN.
        right_words = [w for w in row if w.bbox[0] > hsn_word.bbox[2]]
        unit = None
        if unit_x is not None:
            u_word = next((w for w in right_words if re.fullmatch(r"[A-Za-z]{2,10}", w.text) and abs((w.bbox[0] + w.bbox[2]) / 2 - unit_x) < 0.06), None)
            if u_word:
                unit = u_word.text

        num_words = [(w, _parse_number(w.text)) for w in right_words if _parse_number(w.text) is not None]

        def nearest(target_x: float | None, max_dist: float = 0.075) -> float | None:
            if target_x is None or not num_words:
                return None
            best = min(num_words, key=lambda pair: abs((pair[0].bbox[0] + pair[0].bbox[2]) / 2 - target_x))
            return best[1] if abs((best[0].bbox[0] + best[0].bbox[2]) / 2 - target_x) <= max_dist else None

        qty = nearest(qty_x)
        rate = nearest(rate_x)
        taxable = nearest(taxable_x)
        gst_rate = nearest(gst_x, 0.06) if gst_x is not None else None
        # Fallback for PayGURU-style IGST / CGST+SGST rate% columns (a number <= 28 right after taxable_x).
        if gst_rate is None and taxable is not None:
            post_tax = [val for w, val in num_words if w.bbox[0] > taxable_x + 0.02 and 0 < val <= 28]
            if post_tax:
                gst_rate = post_tax[0]

        cgst = nearest(cols.get("cgst"), 0.06) if "cgst" in cols else None
        sgst = nearest(cols.get("sgst"), 0.06) if "sgst" in cols else None
        igst = nearest(cols.get("igst"), 0.06) if "igst" in cols else None
        if cgst == 0:
            cgst = None
        if sgst == 0:
            sgst = None
        if igst == 0:
            igst = None

        items.append(LineItem(
            description=description, hsn_sac=hsn_word.text, quantity=qty, unit=unit,
            rate=rate, taxable_value=taxable, gst_rate=gst_rate, cgst=cgst, sgst=sgst, igst=igst,
        ))

    # Extract totals from labeled footer lines and/or unlabeled summary row.
    totals: dict = {"explicit_grand": False}
    footer_text = "\n".join(_row_text(r) for r in rows[footer_start:])
    # Use layout-segmented matching on footer rows so left/right columns don't mix.
    for row in rows[footer_start:]:
        rt = _row_text(row)
        nums = [(_parse_number(w.text), w) for w in row if _parse_number(w.text) is not None]
        if not nums:
            continue
        right_val = nums[-1][0]
        low = rt.lower()
        if "taxable amount" in low or "taxable value" in low:
            totals["taxable_amount"] = right_val
        elif re.search(r"\bgrand\s*total\b|\btotal\s*invoice\s*amount\b|\bnet\s*amount\b", low):
            totals["grand_total"] = right_val
            totals["explicit_grand"] = True
        elif re.search(r"\bround\s*off\b", low):
            totals["round_off"] = right_val if right_val != 0 else None
        elif re.search(r"\bcgst\b", low) and "sgst" not in low:
            totals["cgst"] = right_val if right_val != 0 else None
        elif re.search(r"\bsgst\b", low):
            totals["sgst"] = right_val if right_val != 0 else None
        elif re.search(r"\bigst\b", low):
            totals["igst"] = right_val if right_val != 0 else None

    if summary_idx is not None:
        srow = rows[summary_idx]
        snums = [(w, _parse_number(w.text)) for w in srow if _parse_number(w.text) is not None]
        if "taxable_amount" not in totals and snums:
            best_t = min(snums, key=lambda pair: abs((pair[0].bbox[0] + pair[0].bbox[2]) / 2 - taxable_x))
            if abs((best_t[0].bbox[0] + best_t[0].bbox[2]) / 2 - taxable_x) < 0.09:
                totals["taxable_amount"] = best_t[1]
        # Total tax on the right of the summary row (e.g. PayGURU "Total Tax" column).
        right_tax_nums = [val for w, val in snums if w.bbox[0] > taxable_x + 0.08 and val and val > 0]
        if right_tax_nums and not any(totals.get(k) for k in ("cgst", "sgst", "igst")):
            total_tax = right_tax_nums[-1]
            if intra_hint is True:
                totals["cgst"] = round(total_tax / 2, 2)
                totals["sgst"] = round(total_tax / 2, 2)
            else:
                totals["igst"] = total_tax

    return items, totals


def try_deterministic_extract(doc: ReadResult, text: str) -> InvoiceExtraction | None:
    """Fast-path deterministic extraction for native-text PDFs. Returns None to fall back to Ollama."""
    if not doc.pages or any(p.method != "text" for p in doc.pages):
        return None
    words = [w for p in doc.pages for w in p.words]
    if not words:
        return None

    # 1. Document type
    top_text = text[:1200].lower()
    doc_type = "credit_note" if "credit note" in top_text else "debit_note" if "debit note" in top_text else "invoice"

    # 2. GSTINs in visual order (deduplicated)
    seen_gstins: list[str] = []
    for m in GSTIN_RE.finditer(text.upper()):
        g = m.group(1)
        if g not in seen_gstins:
            seen_gstins.append(g)
    supplier_gstin = seen_gstins[0] if len(seen_gstins) >= 1 else None
    buyer_gstin = seen_gstins[1] if len(seen_gstins) >= 2 else None

    # 3. Header metadata
    invoice_number = _find_label_value(text, r"Invoice\s*No\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.]+)")
    raw_inv_date = _find_label_value(text, r"Invoice\s*Date\s*[:\-]?\s*([^\s,]{6,20})")
    invoice_date = _parse_date(raw_inv_date) if raw_inv_date else None
    raw_due_date = _find_label_value(text, r"Due\s*Date\s*[:\-]?\s*([^\s,]{6,20})")
    due_date = _parse_date(raw_due_date) if raw_due_date else None
    po_number = _find_label_value(text, r"(?:PO\s*Number|P\.?O\.?\s*No\.?|Buyer'?s?\s*Order\s*No\.?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.]+)")
    place_of_supply = _find_label_value(text, r"Place\s*of\s*Supply\s*[:\-]?\s*([A-Za-z][A-Za-z0-9()\-]*(?:\s+[A-Za-z0-9()\-]+){0,4})")
    amount_in_words = _extract_words_amount(text)
    reverse_charge = bool(re.search(r"reverse\s*charge\s*[:\-]?\s*(yes|applicable)\b", text, re.IGNORECASE))

    supplier_name = _extract_supplier_name(text, words, supplier_gstin)
    buyer_name = _extract_buyer_name(words)
    # Never infer supplier_state or place_of_supply from GSTINs; only extract them if explicitly printed.
    supplier_state = _find_label_value(text[:1500], r"State\s*:\s*([A-Za-z][A-Za-z\s]{2,30})(?:\s*\(|$)")

    # 4. Line items & totals
    rows = _group_rows(words)
    table = _find_table_columns(rows)
    if table is None:
        return None
    _, header_end, cols = table
    intra_hint = (supplier_gstin[:2] == buyer_gstin[:2]) if (supplier_gstin and buyer_gstin) else None
    if "igst" in cols and "cgst" not in cols:
        intra_hint = False
    elif "cgst" in cols and "igst" not in cols:
        intra_hint = True

    line_items, totals = _parse_table_and_totals(rows, header_end, cols, intra_hint)
    taxable_amount = totals.get("taxable_amount")
    grand_total = totals.get("grand_total")
    cgst = totals.get("cgst")
    sgst = totals.get("sgst")
    igst = totals.get("igst")
    round_off = totals.get("round_off")

    # 5. Strict acceptance gate: if any core field is missing or line-item sum disagrees, fall back to Ollama.
    if not (invoice_number and invoice_date and supplier_name and taxable_amount is not None and grand_total is not None and line_items):
        return None
    if any(it.taxable_value is None or not it.description for it in line_items):
        return None
    lines_sum = sum(it.taxable_value or 0 for it in line_items)
    if abs(lines_sum - taxable_amount) > 1.0:
        return None
    tax_sum = (cgst or 0) + (sgst or 0) + (igst or 0)
    expected_grand = taxable_amount + tax_sum + (round_off or 0)
    if abs(expected_grand - grand_total) > 1.0 and not totals.get("explicit_grand"):
        return None

    return InvoiceExtraction(
        document_type=doc_type,
        reverse_charge=reverse_charge,
        supplier_name=supplier_name,
        supplier_gstin=supplier_gstin,
        supplier_state=supplier_state,
        buyer_name=buyer_name,
        buyer_gstin=buyer_gstin,
        place_of_supply=place_of_supply,
        invoice_number=invoice_number,
        invoice_date=invoice_date,
        due_date=due_date,
        po_number=po_number,
        currency="INR",
        taxable_amount=taxable_amount,
        cgst=cgst,
        sgst=sgst,
        igst=igst,
        round_off=round_off,
        grand_total=grand_total,
        amount_in_words=amount_in_words,
        line_items=line_items,
    )
