# Aditya: Week 3 self-checks for the extraction pipeline that need no LLM (it is stubbed).
# Run inside the image: docker compose run --rm -v ./apps/ai-service/tests:/app/tests ai-service python -m unittest discover tests
import base64
import io
import json
import unittest
from unittest import mock

import pypdfium2 as pdfium

from app import extraction
from app.document import Word, layout_text, parse_einvoice_qr, read_document
from app.schema import InvoiceExtraction, LineItem, from_llm, llm_schema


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


class ExtractTests(unittest.TestCase):
    def test_values_are_located_and_sourced(self):
        llm = InvoiceExtraction(invoice_number="INV-2026-0042", invoice_date="2026-12-05", supplier_gstin="27aapfu0939f1zv ", grand_total=118000, buyer_name="Not On Page Ltd", line_items=[LineItem(description="Steel", quantity=1, unit="No"), LineItem(unit="AX")])
        with mock.patch.object(extraction, "call_llm", return_value=(llm, {"inputTokens": 10, "outputTokens": 5, "llmMs": 1})):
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


if __name__ == "__main__":
    unittest.main()
