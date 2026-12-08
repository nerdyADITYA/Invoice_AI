# Aditya: Week 3 self-checks for the extraction pipeline that need no LLM (it is stubbed).
# Run inside the image: docker compose run --rm -v ./apps/ai-service/tests:/app/tests ai-service python -m unittest discover tests
import base64
import io
import json
import unittest
from unittest import mock

import pypdfium2 as pdfium

from app import extraction
from app.document import parse_einvoice_qr, read_document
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


if __name__ == "__main__":
    unittest.main()
