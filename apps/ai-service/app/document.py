# Aditya: turns a PDF or image into words with page positions, cheapest source first (plan module 4):
# native PDF text where the page has it, Tesseract OCR otherwise, plus the e-invoice QR when present.
# Boxes are fractions of the page (0..1, origin top-left) so the review screen can overlay them at any zoom.
import base64
import io
import json
import subprocess
from dataclasses import dataclass, field
from datetime import datetime

import pypdfium2 as pdfium
import zxingcpp
from PIL import Image, ImageOps

# shortcut: fixed page limit and OCR language; make them per-tenant settings when the plan's configurable limits land.
MAX_PAGES = 10
QR_PAGES = 2
MIN_TEXT_CHARS = 40  # a page with less native text than this is treated as scanned
OCR_DPI = 300
MAX_PIXELS = 40_000_000  # downscale huge photos before OCR (also guards against decompression bombs)
OCR_LANG = "eng"


@dataclass
class Word:
    text: str
    page: int  # 1-based
    bbox: tuple[float, float, float, float]


@dataclass
class Page:
    number: int
    method: str  # "text" or "ocr"
    text: str
    words: list[Word] = field(default_factory=list)


@dataclass
class ReadResult:
    pages: list[Page]
    page_count: int
    qr: dict | None


class UnreadableDocument(Exception):
    pass


def read_document(data: bytes) -> ReadResult:
    if data.startswith(b"%PDF-"):
        return _read_pdf(data)
    try:
        image = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
        image.load()
    except Exception as err:
        raise UnreadableDocument(f"Cannot open image: {err}") from err
    return ReadResult(pages=[_ocr_page(image, 1)], page_count=1, qr=_find_qr([image]))


def _read_pdf(data: bytes) -> ReadResult:
    try:
        pdf = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as err:
        raise UnreadableDocument(f"Cannot open PDF: {err}") from err
    pages, qr_images = [], []
    for index in range(min(len(pdf), MAX_PAGES)):
        page = pdf[index]
        native = _native_page(page, index + 1)
        needs_ocr = len(native.text.strip()) < MIN_TEXT_CHARS
        if needs_ocr or index < QR_PAGES:
            image = page.render(scale=OCR_DPI / 72).to_pil()
            if index < QR_PAGES:
                qr_images.append(image)
            if needs_ocr:
                native = _ocr_page(image, index + 1)
        pages.append(native)
    return ReadResult(pages=pages, page_count=len(pdf), qr=_find_qr(qr_images))


def _native_page(page, number: int) -> Page:
    width, height = page.get_size()
    textpage = page.get_textpage()
    words, current, box = [], [], None
    for i in range(textpage.count_chars()):
        char = textpage.get_text_range(i, 1)
        if not char or char.isspace():
            if current:
                words.append(Word("".join(current), number, box))
            current, box = [], None
            continue
        left, bottom, right, top = textpage.get_charbox(i)
        char_box = (left / width, 1 - top / height, right / width, 1 - bottom / height)
        box = char_box if box is None else _union(box, char_box)
        current.append(char)
    if current:
        words.append(Word("".join(current), number, box))
    return Page(number, "text", layout_text(words), words)


LAYOUT_COLUMNS = 160  # characters across the page; one PDF point is ~0.2 characters at A4 width


def layout_text(words: list[Word]) -> str:
    """Aditya: the page text in visual order (rows top to bottom, words placed by their x position).
    A PDF's own text order can list every label of a box before every value ("Invoice No:", "Invoice Date:",
    ..., "P/25-26/IV/0163", "17-03-2026"), and the model then pairs the wrong ones; rebuilding rows from
    the word boxes keeps each label next to its value and each table row on one line."""
    lines: list[list[Word]] = []
    for word in sorted(words, key=lambda w: ((w.bbox[1] + w.bbox[3]) / 2, w.bbox[0])):
        centre, height = (word.bbox[1] + word.bbox[3]) / 2, word.bbox[3] - word.bbox[1]
        if lines:
            last = lines[-1][0].bbox
            if abs(centre - (last[1] + last[3]) / 2) < max(height, last[3] - last[1]) / 2:
                lines[-1].append(word)
                continue
        lines.append([word])
    # A word whose left edge lines up with a word on a nearby line (within three lines) starts a column, e.g. the
    # "Shipped To:" box; alignment with words far down the page is coincidence and does not count.
    def starts_column(word: Word) -> bool:
        height = word.bbox[3] - word.bbox[1]
        return any(w is not word and abs(w.bbox[0] - word.bbox[0]) < 0.002 and height / 2 < abs(w.bbox[1] - word.bbox[1]) < 3 * height for w in words)

    out = []
    for line in lines:
        text, previous = "", None
        for word in sorted(line, key=lambda w: w.bbox[0]):
            # Aditya: words closer than two character widths belong to the same phrase and get one space. Large
            # fonts are wider than a layout column, so column placement alone split titles into
            # "PayGURU      Technosoft", and the model then dropped the first word of the company name. A word
            # that starts an aligned column is never joined: a name filling its box sits only ~1 character from
            # the next box, which merged "Billed To" and "Shipped To" names into one.
            if previous and word.bbox[0] - previous.bbox[2] < 2 * (previous.bbox[2] - previous.bbox[0]) / max(len(previous.text), 1) and not starts_column(word):
                text += " " + word.text
            else:
                column = round(word.bbox[0] * LAYOUT_COLUMNS)
                text += " " * max(1 if text else 0, column - len(text)) + word.text
            previous = word
        out.append(text)
    return "\n".join(out)


def _ocr_page(image: Image.Image, number: int) -> Page:
    if image.width * image.height > MAX_PIXELS:
        long_side = int((MAX_PIXELS * max(image.size) / min(image.size)) ** 0.5)
        image.thumbnail((long_side, long_side))
    png = io.BytesIO()
    image.convert("RGB").save(png, format="PNG")
    out = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", OCR_LANG, "tsv"],
        input=png.getvalue(), capture_output=True, timeout=120, check=True,
    ).stdout.decode("utf-8", "replace")
    words, lines = [], {}
    for row in out.splitlines()[1:]:
        cols = row.split("\t")
        if len(cols) < 12 or not cols[11].strip() or float(cols[10]) < 0:
            continue
        left, top, w, h = (int(c) for c in cols[6:10])
        words.append(Word(cols[11], number, (left / image.width, top / image.height, (left + w) / image.width, (top + h) / image.height)))
        lines.setdefault(tuple(cols[1:5]), []).append(cols[11])
    return Page(number, "ocr", "\n".join(" ".join(line) for line in lines.values()), words)


def _union(a, b):
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def _find_qr(images) -> dict | None:
    for image in images:
        try:
            for barcode in zxingcpp.read_barcodes(image):
                parsed = parse_einvoice_qr(barcode.text)
                if parsed:
                    return parsed
        except Exception:  # a damaged QR must never stop extraction
            continue
    return None


# Signed e-invoice QR (IRP): a JWT whose payload "data" holds the invoice summary as a JSON string.
# shortcut: signature not verified against the GSTN public key (plan: Phase 2), so values are "qr", not "verified-signature".
QR_FIELDS = {"SellerGstin": "supplier_gstin", "BuyerGstin": "buyer_gstin", "DocNo": "invoice_number", "Irn": "irn"}
DOC_TYPES = {"INV": "invoice", "CRN": "credit_note", "DBN": "debit_note"}


def parse_einvoice_qr(text: str) -> dict | None:
    parts = text.strip().split(".")
    if len(parts) != 3:
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
        data = payload.get("data")
        data = json.loads(data) if isinstance(data, str) else data
        if not isinstance(data, dict) or not data.get("Irn"):
            return None
        fields = {target: str(data[src]) for src, target in QR_FIELDS.items() if data.get(src)}
        if data.get("DocTyp") in DOC_TYPES:
            fields["document_type"] = DOC_TYPES[data["DocTyp"]]
        if data.get("DocDt"):
            fields["invoice_date"] = datetime.strptime(data["DocDt"], "%d/%m/%Y").date().isoformat()
        if data.get("TotInvVal") is not None:
            fields["grand_total"] = float(data["TotInvVal"])
        return fields
    except (ValueError, TypeError, KeyError):
        return None
