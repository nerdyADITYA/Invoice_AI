# Aditya: Week 3 self-checks for the extraction pipeline that need no LLM (it is stubbed).
# Run inside the image: docker compose run --rm -v ./apps/ai-service/tests:/app/tests ai-service python -m unittest discover tests
import base64
import io
import json
import unittest
from unittest import mock

import pypdfium2 as pdfium

from app import extraction
from app.document import Page, Word, layout_text, parse_einvoice_qr, read_document
from app.schema import InvoiceExtraction, LineItem, from_llm, header_llm_schema, lines_llm_schema, llm_schema


def make_pdf(lines: list[str]) -> bytes:
    stream = "BT /F1 14 Tf 40 760 Td 18 TL " + " ".join(f"({l}) Tj T*" for l in lines) + " ET"
    objs = [
        "<</Type/Catalog/Pages 2 0 R>>",
        "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
        f"<</Length {len(stream)}>>stream\n{stream}\nendstream",
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    out, offsets = "%PDF-1.4\n", []
    for i, obj in enumerate(objs):
        offsets.append(len(out))
        out += f"{i + 1} 0 obj{obj}endobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer<</Size {len(objs) + 1}/Root 1 0 R>>\nstartxref\n{xref}\n%%EOF\n"
    return out.encode()


LINES = ["TAX INVOICE", "Invoice No: INV-2026-0042", "Invoice Date: 05/12/2026", "Supplier GSTIN: 27AAPFU0939F1ZV", "Grand Total: 1,18,000.00"]


def qr_jwt(data: dict) -> str:
    enc = lambda obj: base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")
    return f"{enc({'alg': 'RS256'})}.{enc({'data': json.dumps(data)})}.c2ln"


class QrTests(unittest.TestCase):
    def test_parses_einvoice_payload(self):
        fields = parse_einvoice_qr(qr_jwt({"SellerGstin": "27AAPFU0939F1ZV", "BuyerGstin": "29AABCU9603R1ZM", "DocNo": "INV-1", "DocTyp": "CRN", "DocDt": "05/12/2026", "TotInvVal": 118000, "Irn": "abc123"}))
        self.assertEqual(fields, {"supplier_gstin": "27AAPFU0939F1ZV", "buyer_gstin": "29AABCU9603R1ZM", "invoice_number": "INV-1", "irn": "abc123", "document_type": "credit_note", "invoice_date": "2026-12-05", "grand_total": 118000.0})

    def test_ignores_other_qr_codes(self):
        self.assertIsNone(parse_einvoice_qr("upi://pay?pa=x@bank"))
        self.assertIsNone(parse_einvoice_qr("a.b.c"))
        self.assertIsNone(parse_einvoice_qr(qr_jwt({"DocNo": "1"})))


class ReadTests(unittest.TestCase):
    def test_native_pdf_text_with_boxes(self):
        doc = read_document(make_pdf(LINES))
        page = doc.pages[0]
        self.assertEqual(page.method, "text")
        self.assertIn("INV-2026-0042", page.text)
        word = next(w for w in page.words if w.text == "INV-2026-0042")
        x0, y0, x1, y1 = word.bbox
        self.assertTrue(0 < x0 < x1 < 1 and 0 < y0 < y1 < 0.2, word.bbox)  # near the top of the page

    def test_scanned_page_uses_ocr(self):
        image = pdfium.PdfDocument(make_pdf(LINES))[0].render(scale=300 / 72).to_pil()
        png = io.BytesIO()
        image.save(png, format="PNG")
        page = read_document(png.getvalue()).pages[0]
        self.assertEqual(page.method, "ocr")
        self.assertIn("INV-2026-0042", page.text)

    def test_rejects_garbage(self):
        with self.assertRaises(Exception):
            read_document(b"%PDF-1.4 not really")


class SchemaTests(unittest.TestCase):
    def test_llm_placeholders_become_null(self):
        raw = json.dumps({"document_type": "invoice", "supplier_name": "", "cgst": 0, "igst": 18.5, "reverse_charge": False, "line_items": [{"description": "Bolt", "discount": 0}]})
        parsed = from_llm(raw)
        self.assertIsNone(parsed.supplier_name)
        self.assertIsNone(parsed.cgst)
        self.assertEqual(parsed.igst, 18.5)
        self.assertIs(parsed.reverse_charge, False)  # False is an answer, not a placeholder
        self.assertIsNone(parsed.line_items[0].discount)
        self.assertNotIn("anyOf", json.dumps(llm_schema()))

    def test_short_keys_map_back_and_rare_fields_are_optional(self):
        # Aditya: speed plan steps 2-3 — the model writes short keys; the rest of the pipeline sees full names.
        schema = llm_schema()
        self.assertIn("inv_no", schema["required"])
        self.assertNotIn("invoice_number", schema["properties"])
        self.assertNotIn("irn", schema["required"])
        self.assertIn("irn", schema["properties"])
        self.assertEqual(schema["$defs"]["LineItem"]["required"], ["desc", "hsn", "qty", "unit", "rate", "taxable", "gst_pct"])
        self.assertIn("discount", schema["$defs"]["LineItem"]["properties"])
        raw = json.dumps({"doc_type": "invoice", "inv_no": "P/25-26/IV/0163", "taxable": 120465, "supplier": "PayGURU", "lines": [{"desc": "Lock", "hsn": "8301", "qty": 9, "rate": 4360, "taxable": 39240, "gst_pct": 18}]})
        parsed = from_llm(raw)
        self.assertEqual((parsed.invoice_number, parsed.taxable_amount, parsed.supplier_name, parsed.irn), ("P/25-26/IV/0163", 120465, "PayGURU", None))
        line = parsed.line_items[0]
        self.assertEqual((line.description, line.hsn_sac, line.quantity, line.taxable_value, line.gst_rate), ("Lock", "8301", 9, 39240, 18))


class ExtractTests(unittest.TestCase):
    def test_values_are_located_and_sourced(self):
        llm = InvoiceExtraction(invoice_number="INV-2026-0042", invoice_date="2026-12-05", supplier_gstin="27aapfu0939f1zv ", grand_total=118000, buyer_name="Not On Page Ltd", line_items=[LineItem(description="Steel", quantity=1, unit="No"), LineItem(unit="AX")])
        with mock.patch.object(extraction, "EXTRACTION_SPLIT", False), mock.patch.object(extraction, "call_llm", return_value=(llm, {"inputTokens": 10, "outputTokens": 5, "llmMs": 1})):
            result = extraction.extract(make_pdf(LINES))
        header = result["header"]
        self.assertEqual(header["invoice_number"]["source"], "text")
        self.assertEqual(header["invoice_number"]["page"], 1)
        self.assertIsNotNone(header["invoice_date"]["bbox"])  # ISO value found as 05/12/2026
        self.assertEqual(header["supplier_gstin"]["value"], "27AAPFU0939F1ZV")
        self.assertIsNotNone(header["grand_total"]["bbox"])  # 118000 found as 1,18,000.00
        self.assertIsNone(header["buyer_name"]["bbox"])
        self.assertIsNone(header["due_date"]["source"])
        self.assertIsNone(result["lineItems"][0]["quantity"]["bbox"])  # too small to locate reliably
        self.assertIsNotNone(result["lineItems"][0]["unit"]["bbox"])  # "No:" is a whole word on the page
        self.assertIsNone(result["lineItems"][1]["unit"]["bbox"])  # "AX" only occurs inside "TAX"
        self.assertEqual(result["engine"]["promptVersion"], extraction.PROMPT_VERSION)



class LayoutTextTest(unittest.TestCase):
    # Aditya: labels listed before values in the PDF's own order must come out on the same row as their value.
    def test_rows_follow_the_page_not_the_pdf_order(self):
        def w(text, x, y):
            return Word(text, 1, (x, y, x + 0.1, y + 0.01))

        words = [w("Invoice No:", 0.6, 0.10), w("Invoice Date:", 0.6, 0.12), w("P/25-26/IV/0163", 0.75, 0.101), w("17-03-2026", 0.75, 0.121), w("From", 0.05, 0.10)]
        lines = layout_text(words).split("\n")
        self.assertEqual([line.split() for line in lines], [["From", "Invoice", "No:", "P/25-26/IV/0163"], ["Invoice", "Date:", "17-03-2026"]])
        self.assertLess(lines[0].index("From"), lines[0].index("Invoice No:"))


class RepairLineTest(unittest.TestCase):
    # Aditya: an invented rate is replaced by the printed row's numbers that multiply out; consistent lines stay.
    def row(self, *texts):
        return [Word(t, 1, (0.05 + i * 0.08, 0.30, 0.1 + i * 0.08, 0.31)) for i, t in enumerate(texts)]

    def test_invented_rate_is_taken_from_the_row(self):
        words = self.row("1", "85437099", "9.00", "7,950.00", "71,550.00", "71,550.00", "18.00", "12,879.00", "12,879.00")
        item = {"hsn_sac": "85437099", "quantity": 9, "rate": 9000, "taxable_value": 79500, "discount": None}
        extraction.repair_line(item, words)
        self.assertEqual((item["quantity"], item["rate"], item["taxable_value"]), (9, 7950, 71550))

    def test_serial_number_times_qty_is_not_mistaken_for_the_row(self):
        words = self.row("2", "8301", "9.00", "4,360.00", "39,240.00", "18.00")
        # 9 × 484.44 = 4,360 adds up, but neither number is the printed rate/amount.
        item = {"hsn_sac": "8301", "quantity": 9, "rate": 484.44, "taxable_value": 4360, "discount": None}
        extraction.repair_line(item, words)
        self.assertEqual((item["rate"], item["taxable_value"]), (4360, 39240))

    def test_printed_values_are_left_alone(self):
        # Rate and amount both on the row: kept, even though another triple (2 × 10 = 20) exists.
        item = {"hsn_sac": "8301", "quantity": 3, "rate": 5, "taxable_value": 15, "discount": None}
        extraction.repair_line(item, self.row("8301", "3.00", "5.00", "15.00", "2", "10", "20"))
        self.assertEqual((item["rate"], item["taxable_value"]), (5, 15))



class NameAndTaxRepairTest(unittest.TestCase):
    # Aditya: wrapped names get their suffix back, wide-font titles keep their words together, and a tax amount
    # copied from the rate column is replaced by the printed amount.
    @staticmethod
    def words(*specs):
        # (text, left, top): each character is 0.01 wide, each line 0.012 high
        return [Word(t, 1, (x, y, x + 0.01 * len(t), y + 0.012)) for t, x, y in specs]

    def test_wrapped_suffix_is_added(self):
        words = self.words(("CLEAN", 0.30, 0.20), ("SOLAR", 0.37, 0.20), ("POWER", 0.44, 0.20), ("(TUMKUR)", 0.51, 0.20),
                           ("PRIVATE", 0.30, 0.214), ("LIMITED", 0.38, 0.214), ("VILLAGE,HANURU", 0.60, 0.214))
        self.assertEqual(extraction.complete_name("CLEAN SOLAR POWER (TUMKUR)", words), "CLEAN SOLAR POWER (TUMKUR) PRIVATE LIMITED")
        wrapped_earlier = self.words(("CLEAN", 0.30, 0.20), ("SOLAR", 0.37, 0.20), ("POWER", 0.44, 0.20), ("(GULBARGA)", 0.30, 0.214), ("PRIVATE", 0.41, 0.214), ("LIMITED", 0.49, 0.214))
        self.assertEqual(extraction.complete_name("CLEAN SOLAR POWER", wrapped_earlier), "CLEAN SOLAR POWER (GULBARGA) PRIVATE LIMITED")

    def test_other_text_below_is_not_added(self):
        words = self.words(("Kadia", 0.30, 0.20), ("Engineering", 0.36, 0.20), ("Plot", 0.30, 0.214), ("14,", 0.35, 0.214))
        self.assertEqual(extraction.complete_name("Kadia Engineering", words), "Kadia Engineering")
        self.assertEqual(extraction.complete_name("Acme Pvt Ltd", words), "Acme Pvt Ltd")

    def test_large_font_title_stays_one_phrase(self):
        # 0.03 per character (big title font) with normal word gaps: far wider than a layout column.
        words = [Word("PayGURU", 1, (0.20, 0.05, 0.41, 0.08)), Word("Technosoft", 1, (0.44, 0.05, 0.74, 0.08))]
        self.assertIn("PayGURU Technosoft", layout_text(words))

    def test_igst_copied_from_rate_column_is_fixed(self):
        words = self.words(("85437099", 0.30, 0.30), ("9.00", 0.40, 0.30), ("795.00", 0.45, 0.30), ("7,155.00", 0.52, 0.30), ("18.00", 0.62, 0.30), ("1,287.90", 0.70, 0.30))
        item = {"hsn_sac": "85437099", "quantity": 9, "rate": 795, "taxable_value": 7155, "gst_rate": 18, "igst": 18, "cgst": None, "sgst": None, "discount": None}
        extraction.repair_line(item, words)
        self.assertEqual(item["igst"], 1287.9)

    def test_line_taxes_come_from_the_row(self):
        # Aditya: the model no longer writes line taxes; an intra-state row gives CGST/SGST and the line total.
        self.assertNotIn("igst", llm_schema()["$defs"]["LineItem"]["properties"])
        words = self.words(("7208", 0.30, 0.30), ("2.00", 0.36, 0.30), ("500.00", 0.42, 0.30), ("1,000.00", 0.50, 0.30), ("9%", 0.60, 0.30), ("90.00", 0.64, 0.30), ("9%", 0.70, 0.30), ("90.00", 0.74, 0.30), ("1,180.00", 0.82, 0.30))
        item = {"hsn_sac": "7208", "quantity": 2, "rate": 500, "taxable_value": 1000, "gst_rate": 18, "discount": None}
        extraction.repair_line(item, words)
        self.assertEqual((item["cgst"], item["sgst"], item.get("igst"), item["total"]), (90, 90, None, 1180))

    def test_misread_hsn_does_not_take_another_items_row(self):
        # Aditya: line 2 copied line 1's HSN; only line 1 (whose rate is on that row) is repaired from it.
        words = self.words(("85369090", 0.30, 0.30), ("9.00", 0.40, 0.30), ("900.00", 0.45, 0.30), ("8,100.00", 0.52, 0.30), ("18.00", 0.62, 0.30), ("1,458.00", 0.70, 0.30),
                           ("85359090", 0.30, 0.33), ("9.00", 0.40, 0.33), ("175.00", 0.45, 0.33), ("1,575.00", 0.52, 0.33), ("18.00", 0.62, 0.33), ("283.50", 0.70, 0.33))
        first = {"hsn_sac": "85369090", "quantity": 9, "rate": 900, "taxable_value": 8100, "gst_rate": 18, "discount": None}
        second = {"hsn_sac": "85369090", "quantity": 9, "rate": 175, "taxable_value": 1575, "gst_rate": 18, "discount": None}
        extraction.repair_lines({"line_items": [first, second]}, words)
        self.assertEqual((second["rate"], second["taxable_value"]), (175, 1575))
        self.assertEqual(first["igst"], 1458)

    def test_intra_state_tax_with_component_rate_is_cgst(self):
        # Aditya: the model gave 9 (the CGST rate) as the GST rate; the header is CGST + SGST, so 5,850 is CGST.
        words = self.words(("998313", 0.30, 0.30), ("1.00", 0.36, 0.30), ("65,000.00", 0.42, 0.30), ("65,000.00", 0.50, 0.30), ("9%", 0.60, 0.30), ("5,850.00", 0.64, 0.30))
        item = {"hsn_sac": "998313", "quantity": 1, "rate": 65000, "taxable_value": 65000, "gst_rate": 9, "discount": None}
        extraction.repair_lines({"line_items": [item], "cgst": 5850, "sgst": 5850, "igst": None}, words)
        self.assertEqual((item["cgst"], item["sgst"], item["igst"]), (5850, 5850, None))

    def test_row_written_twice_is_dropped(self):
        # Aditya: line 1 repeated by the model; its HSN is printed once, so the copy goes and line 2 moves up.
        words = self.words(("85369090", 0.30, 0.30), ("9.00", 0.40, 0.30), ("900.00", 0.45, 0.30), ("8,100.00", 0.52, 0.30),
                           ("85359090", 0.30, 0.33), ("9.00", 0.40, 0.33), ("175.00", 0.45, 0.33), ("1,575.00", 0.52, 0.33))
        line = lambda hsn, rate, amount: {"hsn_sac": hsn, "quantity": 9, "rate": rate, "taxable_value": amount, "gst_rate": 18, "discount": None}  # noqa: E731
        values = {"line_items": [line("85369090", 900, 8100), line("85369090", 900, 8100), line("85359090", 175, 1575)], "igst": 1741.5, "cgst": None}
        extraction.repair_lines(values, words)
        self.assertEqual([i["hsn_sac"] for i in values["line_items"]], ["85369090", "85359090"])

    def test_single_line_without_row_taxes_takes_header_taxes(self):
        # Aditya: the row prints only qty × rate = amount; the header CGST/SGST belong to the one line.
        words = self.words(("7208", 0.30, 0.30), ("10.00", 0.36, 0.30), ("6,500.00", 0.42, 0.30), ("65,000.00", 0.50, 0.30))
        item = {"hsn_sac": "7208", "quantity": 10, "rate": 6500, "taxable_value": 65000, "gst_rate": 18, "discount": None}
        extraction.repair_lines({"line_items": [item], "cgst": 5850, "sgst": 5850, "igst": None}, words)
        self.assertEqual((item["cgst"], item["sgst"], item["igst"]), (5850, 5850, None))

    def test_repeated_hsn_rows_are_told_apart_by_taxable_value(self):
        # Aditya: two lines with the same HSN (998313): each row is found from its own taxable value and gets its taxes.
        words = self.words(("998313", 0.30, 0.30), ("1", 0.40, 0.30), ("42,000.00", 0.45, 0.30), ("42,000.00", 0.52, 0.30), ("18%", 0.60, 0.30), ("3,780.00", 0.64, 0.30), ("3,780.00", 0.70, 0.30),
                           ("998313", 0.30, 0.33), ("6", 0.40, 0.33), ("1,800.00", 0.45, 0.33), ("10,800.00", 0.52, 0.33), ("18%", 0.60, 0.33), ("972.00", 0.64, 0.33), ("972.00", 0.70, 0.33))
        line = lambda q, r, t: {"hsn_sac": "998313", "quantity": q, "rate": r, "taxable_value": t, "gst_rate": 18, "discount": None}  # noqa: E731
        first, second = line(1, 42000, 42000), line(6, 1800, 10800)
        extraction.repair_lines({"line_items": [first, second], "cgst": 4752, "sgst": 4752, "igst": None}, words)
        self.assertEqual((first["cgst"], second["cgst"], second["sgst"]), (3780, 972, 972))

    def test_hsn_read_as_quantity_is_put_back(self):
        # Aditya: the model gave the HSN code 4802 as the quantity and invented HSN 7201; the row says 50 × 238.00.
        words = self.words(("1", 0.05, 0.30), ("4802", 0.30, 0.30), ("50", 0.37, 0.30), ("REAM", 0.40, 0.30), ("238.00", 0.48, 0.30), ("11,900.00", 0.56, 0.30), ("12%", 0.64, 0.30), ("714.00", 0.70, 0.30), ("714.00", 0.78, 0.30))
        item = {"hsn_sac": "7201", "quantity": 4802, "rate": 238, "taxable_value": 11900, "gst_rate": 12, "discount": None}
        extraction.repair_lines({"line_items": [item], "cgst": 714, "sgst": 714, "igst": None}, words)
        self.assertEqual((item["hsn_sac"], item["quantity"], item["rate"], item["cgst"]), ("4802", 50, 238, 714))

    def test_row_added_up_wrong_by_the_supplier_is_kept(self):
        # Aditya: 500 × 58.00 is 29,000 but the row prints 27,500; the printed values stay for ARITH.LINE to flag.
        words = self.words(("1", 0.05, 0.30), ("4911", 0.30, 0.30), ("500", 0.37, 0.30), ("58.00", 0.48, 0.30), ("27,500.00", 0.56, 0.30), ("18%", 0.64, 0.30), ("2,475.00", 0.70, 0.30), ("2,475.00", 0.78, 0.30))
        item = {"hsn_sac": "4911", "quantity": 500, "rate": 58, "taxable_value": 27500, "gst_rate": 18, "discount": None}
        extraction.repair_lines({"line_items": [item], "cgst": 2475, "sgst": 2475, "igst": None}, words)
        self.assertEqual((item["quantity"], item["rate"], item["taxable_value"], item["cgst"]), (500, 58, 27500, 2475))


class SplitAndOptimizationTest(unittest.TestCase):
    def test_split_document_text_separates_header_and_batches_lines(self):
        page_text = "\n".join([
            "TAX INVOICE",
            "Supplier: Bluepeak Hardware Traders   GSTIN: 07AACFB4417T1Z3",
            "#  Description             HSN/SAC  Qty  Unit  Rate     Taxable   GST%",
            "1  Door Hinges             8302     60   PAIR  145.00   8,700.00  18%",
            "2  Mortise Lock Set        8301     20   SET   1180.00  23,600.00 18%",
            "3  Cabinet Handles         8302     80   PCS   96.50    7,720.00  18%",
            "4  PVC Pipe                3917     40   PCS   212.00   8,480.00  18%",
            "5  Portland Cement         2523     30   BAG   395.00   11,850.00 28%",
            "Taxable Amount   60,350.00",
            "Grand Total      71,213.00",
        ])
        header_text, batches = extraction.split_document_text([Page(1, "text", page_text, [])], max_batch_rows=2)
        self.assertIn("Supplier: Bluepeak Hardware Traders", header_text)
        self.assertIn("Grand Total      71,213.00", header_text)
        self.assertNotIn("Door Hinges", header_text)
        self.assertEqual(len(batches), 3)
        for batch in batches:
            self.assertIn("HSN/SAC", batch)
        self.assertIn("Door Hinges", batches[0])
        self.assertIn("Portland Cement", batches[2])

    def test_header_and_lines_schemas_omit_skipped_fields(self):
        h = header_llm_schema({"supplier_gstin", "grand_total", "amount_in_words"})
        self.assertNotIn("lines", h["properties"])
        self.assertNotIn("supplier_gstin", h["properties"])
        self.assertNotIn("grand_total", h["properties"])
        self.assertNotIn("in_words", h["properties"])
        l = lines_llm_schema()
        self.assertEqual(list(l["properties"].keys()), ["lines"])

    def test_call_llm_split_merges_parallel_batches(self):
        page_text = "\n".join([
            "TAX INVOICE",
            "Supplier: Acme Ltd",
            "# Description  HSN  Qty  Rate  Taxable",
            "1 Bolt         7318 10   50    500",
            "2 Nut          7318 20   25    500",
            "Grand Total 1180",
        ])
        responses = {
            extraction.HEADER_SYSTEM_PROMPT: (json.dumps({"doc_type": "invoice", "supplier": "Acme Ltd", "inv_no": "INV-1", "taxable": 1000, "grand_total": 1180}), {"inputTokens": 100, "outputTokens": 40, "llmMs": 500, "loadMs": 5, "readMs": 50, "writeMs": 450}),
            extraction.LINES_SYSTEM_PROMPT: (json.dumps({"lines": [{"desc": "Bolt", "hsn": "7318", "qty": 10, "unit": "PCS", "rate": 50, "taxable": 500, "gst_pct": 18}]}), {"inputTokens": 80, "outputTokens": 30, "llmMs": 400, "loadMs": 5, "readMs": 40, "writeMs": 360}),
        }
        with mock.patch.object(extraction, "_ollama_chat", side_effect=lambda sys_p, txt, sch: responses[sys_p]):
            parsed, usage = extraction.call_llm_split([Page(1, "text", page_text, [])])
        self.assertEqual(parsed.supplier_name, "Acme Ltd")
        self.assertEqual(parsed.grand_total, 1180)
        self.assertEqual(len(parsed.line_items), 1)
        self.assertEqual(parsed.line_items[0].hsn_sac, "7318")
        self.assertEqual(usage["batches"], 2)
        self.assertEqual(usage["outputTokens"], 70)

    def test_extract_amount_in_words(self):
        text = "Amount in words:\nRupees One Lakh Twenty-Seven Thousand Five Hundred Four Only       Grand Total 1,27,504.00"
        self.assertEqual(extraction.extract_amount_in_words(text), "Rupees One Lakh Twenty-Seven Thousand Five Hundred Four Only")
        self.assertIsNone(extraction.extract_amount_in_words("No words here"))

    def test_deterministic_fast_path_skips_llm_on_structured_pdf(self):
        pdf = make_pdf([
            "TAX INVOICE",
            "Acme Steels Pvt Ltd",
            "GSTIN: 27AAPFU0939F1ZV",
            "Invoice No: INV-2026-99   Invoice Date: 05/12/2026",
            "Bill To",
            "Lotus Grid Retail Pvt Ltd",
            "GSTIN: 29AACCL7731M1Z0",
            "#  Description   HSN/SAC  Qty  Unit  Rate     Taxable   GST%  IGST      Amount",
            "1  MS Plate      7208     10   NOS   1,000.00 10,000.00 18%   1,800.00  11,800.00",
            "Taxable Amount 10,000.00",
            "IGST 1,800.00",
            "Grand Total 11,800.00",
            "For Acme Steels Pvt Ltd",
        ])
        with mock.patch.object(extraction, "call_llm", side_effect=AssertionError("LLM should not be called")):
            result = extraction.extract(pdf)
        self.assertEqual(result["engine"]["llm"], "deterministic")
        self.assertEqual(result["header"]["invoice_number"]["value"], "INV-2026-99")
        self.assertEqual(result["header"]["grand_total"]["value"], 11800.0)
        self.assertEqual(result["lineItems"][0]["hsn_sac"]["value"], "7208")


if __name__ == "__main__":
    unittest.main()
