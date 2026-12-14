# Aditya: generates the sandbox's synthetic sample invoices (fictional companies, products and GSTINs with
# valid check digits) into apps/frontend/public/samples, plus index.json for the sample gallery. Some samples
# carry a deliberate mistake for the checks to catch. Text PDFs come from a tiny built-in PDF writer; the photo
# and scan variants are rasterised with pypdfium2 + Pillow, so run it where those are installed, e.g.:
#   docker compose run --rm --no-deps -v "<repo>/apps/frontend:/work" -w /work ai-service python scripts/make_samples.py
# The saved AI results (<file>.result.json) are made separately by sending each file to /api/v1/sandbox/extract.
import json
import random
from datetime import date, timedelta
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'public' / 'samples'
W, H = 595, 842  # A4 in points

# ---------- GSTIN with a valid check digit (same algorithm as the backend's utils/gstin.js) ----------
CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'


def gstin(state, pan):
    body = f'{state}{pan}1Z'
    total = 0
    for i, ch in enumerate(body):
        product = CHARS.index(ch) * (1 if i % 2 == 0 else 2)
        total += product // 36 + product % 36
    return body + CHARS[(36 - total % 36) % 36]


STATES = {'29': 'Karnataka', '33': 'Tamil Nadu', '27': 'Maharashtra', '24': 'Gujarat', '08': 'Rajasthan', '06': 'Haryana', '36': 'Telangana', '32': 'Kerala', '07': 'Delhi'}

# All names, addresses and PANs are invented for the sandbox.
PARTIES = {
    'lotus': ('Lotus Grid Retail Pvt Ltd', ['No. 14, 3rd Cross, Indiranagar', 'Bengaluru 560038'], '29', 'AACCL7731M'),
    'harbour': ('Harbourline Hospitality LLP', ['Unit 5, Seabreeze Arcade, Andheri East', 'Mumbai 400069'], '27', 'AAHFH2208Q'),
    'nilgiri': ('Nilgiri Mist Tea Co.', ['22 Estate Road, Coonoor', 'Nilgiris 643101'], '33', 'AAFFN4821K'),
    'copperleaf': ('Copperleaf Office Supplies Pvt Ltd', ['88 Commercial Street', 'Bengaluru 560001'], '29', 'AACCC5590D'),
    'kestrel': ('Kestrel Byte Systems LLP', ['Office 702, Riverfront Tower, Baner', 'Pune 411045'], '27', 'AAJFK3307L'),
    'velvetine': ('Velvetine Paints & Coatings Pvt Ltd', ['Plot 41, GIDC Estate, Vatva', 'Ahmedabad 382445'], '24', 'AACCV8812R'),
    'tarangini': ('Tarangini Ceramics', ['B-17, Industrial Area, Sitapura', 'Jaipur 302022'], '08', 'AAEFT6643B'),
    'sundarvan': ('Sundarvan Agro Foods Pvt Ltd', ['Survey No. 9, Hosur Road', 'Bengaluru 560100'], '29', 'AACCS1176H'),
    'ironbark': ('Ironbark Fasteners Pvt Ltd', ['Plot 233, Sector 24', 'Faridabad 121005'], '06', 'AACCI9024P'),
    'pebblestone': ('Pebblestone Logistics', ['3-6-112, Himayatnagar', 'Hyderabad 500029'], '36', 'AAPFP5531C'),
    'orchid': ('Orchid Valley Pharma Distributors', ['XXIV/318, MG Road', 'Kochi 682016'], '32', 'AACFO7765E'),
    'saffron': ('Saffron Kite Printers', ['12 Old Airport Road', 'Bengaluru 560017'], '29', 'AAGFS2290N'),
    'bluepeak': ('Bluepeak Hardware Traders', ['1462, Chandni Chowk', 'New Delhi 110006'], '07', 'AACFB4417T'),
}


def party(key):
    name, address, state, pan = PARTIES[key]
    return {'name': name, 'address': address, 'state': state, 'gstin': gstin(state, pan)}


# (description, HSN/SAC, quantity, unit, rate, GST %)
SAMPLES = [
    dict(file='nilgiri-mist-tea.pdf', layout='A', supplier='nilgiri', buyer='lotus', number='NMT/26-27/0142', date=date(2026, 11, 4), due=30, po='LG-PO-5521',
         items=[('Orthodox Black Tea 250 g', '0902', 120, 'PCS', 185.00, 5), ('Green Tea Leaf 100 g', '0902', 80, 'PCS', 142.50, 5), ('Masala Chai Blend 500 g', '0902', 40, 'PCS', 310.00, 5)],
         title='Nilgiri Mist Tea Co.', note='Tea, inter-state (IGST) · text PDF'),
    dict(file='copperleaf-office-supplies.pdf', layout='B', supplier='copperleaf', buyer='lotus', number='CL-2026-0871', date=date(2026, 11, 12), due=15, po='LG-PO-5560',
         items=[('A4 Copier Paper 75 GSM (ream)', '4802', 50, 'REAM', 238.00, 12), ('Gel Pens Blue (box of 10)', '9608', 30, 'BOX', 120.00, 18), ('Box Files Heavy Duty', '4820', 25, 'PCS', 95.00, 18), ('Whiteboard Markers (set of 4)', '9608', 20, 'SET', 160.00, 18)],
         title='Copperleaf Office Supplies', note='Stationery, same state (CGST + SGST) · text PDF'),
    dict(file='kestrel-byte-services.pdf', layout='C', supplier='kestrel', buyer='harbour', number='KBS/INV/2611', date=date(2026, 11, 18), due=30, po=None,
         items=[('Website maintenance - November', '998313', 1, 'MONTH', 42000.00, 18), ('Cloud hosting (3 servers)', '998315', 3, 'MONTH', 6500.00, 18), ('Support hours beyond plan', '998313', 6, 'HRS', 1800.00, 18)],
         title='Kestrel Byte Systems', note='IT services (SAC), same state · text PDF'),
    dict(file='velvetine-paints-photo.jpg', kind='photo', layout='A', supplier='velvetine', buyer='lotus', number='VPC/2026/1934', date=date(2026, 11, 21), due=45, po='LG-PO-5602',
         items=[('Interior Emulsion White 20 L', '3209', 12, 'DRUM', 4350.00, 18), ('Exterior Weatherguard 10 L', '3209', 8, 'DRUM', 3920.00, 18), ('Wood Primer 4 L', '3208', 15, 'TIN', 860.00, 18)],
         title='Velvetine Paints (phone photo)', note='Paints, IGST · photo taken on a phone; expect a few misreads to correct'),
    dict(file='tarangini-ceramics-scan.png', kind='scan', layout='B', supplier='tarangini', buyer='harbour', number='TC-0455', date=date(2026, 11, 9), due=30, po='HH/PO/118',
         items=[('Dinner Plates 10 inch', '6912', 200, 'PCS', 145.00, 12), ('Tea Cups with Saucer', '6912', 150, 'SET', 120.00, 12), ('Serving Bowls Large', '6912', 60, 'PCS', 265.00, 12), ('Ceramic Vase Hand-painted', '6913', 10, 'PCS', 1450.00, 18)],
         title='Tarangini Ceramics (tilted scan)', note='Crockery, two GST rates · slightly tilted scan; expect a few misreads to correct'),
    dict(file='sundarvan-agro-scanned.pdf', kind='scanpdf', layout='C', supplier='sundarvan', buyer='lotus', number='SAF/1102/26', date=date(2026, 11, 26), due=21, po='LG-PO-5644',
         items=[('Sona Masoori Rice 25 kg', '1006', 40, 'BAG', 1480.00, 5), ('Toor Dal 1 kg (branded)', '0713', 150, 'PCS', 168.00, 5), ('Cold Pressed Groundnut Oil 1 L', '1508', 120, 'BTL', 245.00, 5)],
         title='Sundarvan Agro Foods (scanned PDF)', note='Groceries · scanned PDF with no text layer; expect a few misreads to correct'),
    dict(file='ironbark-fasteners-wrong-total.pdf', layout='A', supplier='ironbark', buyer='lotus', number='IBF/26-27/3307', date=date(2026, 11, 14), due=30, po='LG-PO-5577',
         items=[('Hex Bolt M10 x 50 (box of 100)', '7318', 30, 'BOX', 690.00, 18), ('Nylon Lock Nut M10 (box of 200)', '7318', 15, 'BOX', 540.00, 18), ('Spring Washer M10 (kg)', '7318', 25, 'KG', 210.00, 18)],
         error={'total_off': 1000}, title='Ironbark Fasteners - wrong total', note='Deliberate mistake: grand total does not add up'),
    dict(file='pebblestone-logistics-bad-gstin.pdf', layout='B', supplier='pebblestone', buyer='harbour', number='PL/FRT/0921', date=date(2026, 11, 28), due=15, po=None,
         items=[('Road freight Hyd-Mumbai (FTL)', '996511', 2, 'TRIP', 38500.00, 12), ('Loading and unloading charges', '996719', 2, 'TRIP', 2500.00, 18)],
         error={'bad_gstin': True}, title='Pebblestone Logistics - bad GSTIN', note='Deliberate mistake: supplier GSTIN check digit is wrong'),
    dict(file='orchid-pharma-wrong-tax-type.pdf', layout='C', supplier='orchid', buyer='lotus', number='OVP-26-1188', date=date(2026, 12, 1), due=30, po='LG-PO-5688',
         items=[('Paracetamol 500 mg strip/10', '3004', 500, 'STRIP', 18.50, 12), ('Cough Syrup 100 ml', '3004', 120, 'BTL', 96.00, 12), ('Digital Thermometer', '9025', 40, 'PCS', 245.00, 18)],
         error={'wrong_tax_type': True}, title='Orchid Valley Pharma - wrong tax type', note='Deliberate mistake: CGST + SGST on an inter-state sale'),
    dict(file='copperleaf-office-supplies-resent.pdf', layout='A', copy_of='copperleaf-office-supplies.pdf', title='Copperleaf resent copy (duplicate)',
         note='Deliberate mistake: same invoice as Copperleaf; open both to see the duplicate check'),
    dict(file='saffron-kite-printers-line-error.pdf', layout='A', supplier='saffron', buyer='lotus', number='SKP/2026/447', date=date(2026, 11, 24), due=30, po='LG-PO-5631',
         items=[('Product catalogues A4, 24 pages', '4911', 500, 'PCS', 58.00, 18), ('Visiting cards (box of 100)', '4911', 40, 'BOX', 220.00, 18), ('Vinyl standee 6 x 3 ft', '4911', 6, 'PCS', 1350.00, 18)],
         error={'line_math': (0, 27500.00)}, title='Saffron Kite Printers - line error', note='Deliberate mistake: quantity x rate does not match line 1'),
    dict(file='bluepeak-hardware.pdf', layout='B', supplier='bluepeak', buyer='harbour', number='BHT/2611/078', date=date(2026, 11, 30), due=30, po='HH/PO/131',
         items=[('Door Hinges SS 4 inch (pair)', '8302', 60, 'PAIR', 145.00, 18), ('Mortise Lock Set', '8301', 20, 'SET', 1180.00, 18), ('Cabinet Handles Brass', '8302', 80, 'PCS', 96.50, 18),
                ('PVC Pipe 1 inch 3 m', '3917', 40, 'PCS', 212.00, 18), ('Portland Cement 50 kg', '2523', 30, 'BAG', 395.00, 28), ('Wall Putty 20 kg', '3214', 25, 'BAG', 640.00, 18),
                ('LED Batten 20 W', '9405', 50, 'PCS', 289.00, 18), ('Copper Wire 1.5 sq mm (90 m)', '8544', 10, 'COIL', 1625.00, 18)],
         title='Bluepeak Hardware Traders', note='Eight lines, 18% and 28% · text PDF'),
]

# ---------- money and words ----------


def inr(n):
    sign = '-' if n < 0 else ''
    whole, frac = f'{abs(n):.2f}'.split('.')
    head, tail = whole[:-3], whole[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return sign + ','.join(groups + [tail]) + '.' + frac


ONES = 'Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split()
TENS = 'Zero Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split()


def words(n):
    def below_1000(x):
        out = []
        if x >= 100:
            out += [ONES[x // 100], 'Hundred']
            x %= 100
        if x >= 20:
            out.append(TENS[x // 10] + ('-' + ONES[x % 10] if x % 10 else ''))
        elif x:
            out.append(ONES[x])
        return out

    rupees, paise = int(n), round((n - int(n)) * 100)
    parts = []
    for size, name in ((10_000_000, 'Crore'), (100_000, 'Lakh'), (1000, 'Thousand')):
        if rupees >= size:
            parts += below_1000(rupees // size) + [name]
            rupees %= size
    parts += below_1000(rupees)
    text = 'Rupees ' + ' '.join(parts)
    return text + (f' and {" ".join(below_1000(paise))} Paise' if paise else '') + ' Only'


# ---------- invoice figures ----------


def figures(s):
    sup, buy = party(s['supplier']), party(s['buyer'])
    error = s.get('error', {})
    intra = sup['state'] == buy['state']
    if error.get('wrong_tax_type'):
        intra = not intra
    if error.get('bad_gstin'):
        last = sup['gstin'][-1]
        sup['gstin'] = sup['gstin'][:-1] + ('7' if last != '7' else '3')
    lines = []
    for i, (desc, hsn, qty, unit, rate, gst) in enumerate(s['items']):
        taxable = round(qty * rate, 2)
        if error.get('line_math') and error['line_math'][0] == i:
            taxable = error['line_math'][1]
        tax = round(taxable * gst / 100, 2)
        half = round(taxable * gst / 200, 2)
        cgst, sgst, igst = (half, half, None) if intra else (None, None, tax)
        lines.append(dict(desc=desc, hsn=hsn, qty=qty, unit=unit, rate=rate, taxable=taxable, gst=gst, cgst=cgst, sgst=sgst, igst=igst,
                          total=round(taxable + (2 * half if intra else tax), 2)))
    taxable = round(sum(l['taxable'] for l in lines), 2)
    cgst = round(sum(l['cgst'] or 0 for l in lines), 2) if intra else None
    sgst = round(sum(l['sgst'] or 0 for l in lines), 2) if intra else None
    igst = None if intra else round(sum(l['igst'] for l in lines), 2)
    exact = round(taxable + (cgst or 0) + (sgst or 0) + (igst or 0), 2)
    grand = float(round(exact))
    round_off = round(grand - exact, 2)
    return dict(sup=sup, buy=buy, intra=intra, lines=lines, taxable=taxable, cgst=cgst, sgst=sgst, igst=igst, round_off=round_off,
                grand=grand + error.get('total_off', 0), words=words(grand))


# ---------- minimal PDF writer (standard Helvetica fonts, one page) ----------


def width(text, size):
    narrow = set(',.: ;!|il-()/')  # rough Helvetica widths, enough for right-aligned numbers
    return sum((0.278 if ch in narrow else 0.556 if ch.isdigit() or ch.islower() else 0.667) for ch in text) * size


class Page:
    def __init__(self):
        self.ops = []

    def text(self, x, y, s, size=9, bold=False, color=(0, 0, 0), align='left'):
        if align == 'right':
            x -= width(s, size)
        elif align == 'center':
            x -= width(s, size) / 2
        esc = s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')
        self.ops.append(f'{color[0]} {color[1]} {color[2]} rg BT /{"F2" if bold else "F1"} {size} Tf {x:.1f} {H - y:.1f} Td ({esc}) Tj ET')

    def line(self, x1, y1, x2, y2, w=0.5, color=(0.6, 0.6, 0.6)):
        self.ops.append(f'{color[0]} {color[1]} {color[2]} RG {w} w {x1:.1f} {H - y1:.1f} m {x2:.1f} {H - y2:.1f} l S')

    def rect(self, x, y, w, h, fill):
        self.ops.append(f'{fill[0]} {fill[1]} {fill[2]} rg {x:.1f} {H - y - h:.1f} {w:.1f} {h:.1f} re f')

    def pdf(self):
        stream = '\n'.join(self.ops).encode('cp1252')
        objs = [
            b'<< /Type /Catalog /Pages 2 0 R >>',
            b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {W} {H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>'.encode(),
            b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
            b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
            b'<< /Length ' + str(len(stream)).encode() + b' >>\nstream\n' + stream + b'\nendstream',
        ]
        out, offsets = bytearray(b'%PDF-1.4\n'), []
        for i, body in enumerate(objs, 1):
            offsets.append(len(out))
            out += f'{i} 0 obj\n'.encode() + body + b'\nendobj\n'
        xref = len(out)
        out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode() + b''.join(f'{o:010d} 00000 n \n'.encode() for o in offsets)
        out += f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
        return bytes(out)


INDIGO, GREY, RED = (0.14, 0.19, 0.48), (0.35, 0.35, 0.4), (0.75, 0.1, 0.1)


def fmt_date(d, layout):
    return d.strftime('%d/%m/%Y') if layout == 'A' else d.strftime('%d-%b-%Y') if layout == 'B' else d.strftime('%d.%m.%Y')


def draw(s, f):
    p, layout = Page(), s['layout']
    sup, buy = f['sup'], f['buy']
    p.rect(20, 14, 555, 18, (1, 0.93, 0.85))
    p.text(W / 2, 27, 'SAMPLE – NOT A REAL INVOICE – fictional companies for the Invoice AI sandbox', 8, True, RED, 'center')

    # Header: supplier left (A, B) or right (C); title and meta opposite.
    sx = 300 if layout == 'C' else 30
    if layout == 'C':  # logo block left, title and meta under it
        p.rect(30, 48, 90, 50, INDIGO)
        p.text(75, 78, sup['name'].split()[0].upper()[:9], 10, True, (1, 1, 1), 'center')
        p.text(30, 122, 'TAX INVOICE', 16, True, INDIGO)
    else:
        p.text(565, 52, 'TAX INVOICE', 16, True, INDIGO, 'right')
    y = 56
    p.text(sx, y, sup['name'], 13 if layout == 'A' else 12, True, INDIGO if layout != 'B' else (0, 0, 0))
    for ln in sup['address']:
        y += 13
        p.text(sx, y, ln, 8.5, color=GREY)
    y += 13
    p.text(sx, y, f'GSTIN: {sup["gstin"]}', 8.5, True)
    y += 13
    p.text(sx, y, f'State: {STATES[sup["state"]]} (Code {sup["state"]})', 8.5, color=GREY)

    meta = [('Invoice No.', s['number']), ('Invoice Date', fmt_date(s['date'], layout)), ('Due Date', fmt_date(s['date'] + timedelta(days=s['due']), layout)),
            ('Place of Supply', f'{STATES[buy["state"]]} ({buy["state"]})')] + ([('PO Number', s['po'])] if s['po'] else [])
    ty, kx = (140, 30) if layout == 'C' else (74, 385)
    for k, v in meta:
        p.text(kx, ty, k, 8.5, color=GREY)
        p.text(kx + 72, ty, f': {v}', 8.5, True)
        ty += 13

    # Bill to
    by = max(y, ty) + 22
    p.line(30, by - 12, 565, by - 12, 0.8, INDIGO if layout != 'B' else (0.2, 0.2, 0.2))
    p.text(30, by, 'Bill To / Ship To', 8.5, True, INDIGO)
    p.text(30, by + 14, buy['name'], 10, True)
    for i, ln in enumerate(buy['address']):
        p.text(30, by + 27 + 12 * i, ln, 8.5, color=GREY)
    p.text(30, by + 27 + 12 * len(buy['address']), f'GSTIN: {buy["gstin"]}   State: {STATES[buy["state"]]} (Code {buy["state"]})', 8.5)

    # Items table
    intra = f['intra']
    cols = [('#', 16, 'left'), ('Description', 124, 'left'), ('HSN/SAC', 40, 'left'), ('Qty', 26, 'right'), ('Unit', 34, 'left'), ('Rate', 48, 'right'), ('Taxable', 56, 'right'), ('GST%', 28, 'right')]
    cols += [('CGST', 46, 'right'), ('SGST', 46, 'right')] if intra else [('IGST', 60, 'right')]
    cols += [('Amount', 0, 'right')]
    xs, x = [], 30
    for _, wdt, _ in cols:
        xs.append(x)
        x += wdt
    edges = xs + [565]
    ty = by + 27 + 12 * len(buy['address']) + 24
    head_fill = {'A': (0.92, 0.93, 0.98), 'B': (1, 1, 1), 'C': INDIGO}[layout]
    head_text = (1, 1, 1) if layout == 'C' else (0, 0, 0)
    p.rect(30, ty - 11, 535, 16, head_fill)
    for i, (name, _, align) in enumerate(cols):
        p.text(edges[i + 1] - 4 if align == 'right' else edges[i] + 3, ty, name, 8, True, head_text, align)
    if layout == 'B':
        p.line(30, ty + 5, 565, ty + 5, 0.8, (0.2, 0.2, 0.2))
    top = ty - 11
    for n, l in enumerate(f['lines'], 1):
        ty += 17
        qty = str(l['qty']) if float(l['qty']).is_integer() else f'{l["qty"]:.2f}'
        cells = [str(n), l['desc'], l['hsn'], qty, l['unit'], inr(l['rate']), inr(l['taxable']), f'{l["gst"]}%']
        cells += [inr(l['cgst']), inr(l['sgst'])] if intra else [inr(l['igst'])]
        cells.append(inr(l['total']))
        for i, (cell, (_, _, align)) in enumerate(zip(cells, cols)):
            p.text(edges[i + 1] - 4 if align == 'right' else edges[i] + 3, ty, cell, 7.6 if i == 1 else 8, align=align)
        if layout != 'A':
            p.line(30, ty + 6, 565, ty + 6, 0.3, (0.8, 0.8, 0.8))
    bottom = ty + 6
    if layout == 'A':  # full grid
        for yy in (top, top + 16, bottom):
            p.line(30, yy, 565, yy, 0.6)
        for xx in edges:
            p.line(xx, top, xx, bottom, 0.6)

    # Totals
    ty = bottom + 22
    rows = [('Taxable Amount', f['taxable'])]
    rows += [('CGST', f['cgst']), ('SGST', f['sgst'])] if intra else [('IGST', f['igst'])]
    rows += [('Round Off', f['round_off'])]
    for k, v in rows:
        p.text(440, ty, k, 9, color=GREY)
        p.text(565, ty, inr(v), 9, align='right')
        ty += 14
    p.line(400, ty - 7, 565, ty - 7, 0.8, INDIGO)
    p.text(410, ty + 6, 'Grand Total (Rs.)', 10.5, True, INDIGO)
    p.text(565, ty + 6, inr(f['grand']), 10.5, True, INDIGO, 'right')
    p.text(30, bottom + 22, 'Amount in words:', 8.5, True)
    p.text(30, bottom + 35, f['words'], 8.5)
    p.text(30, bottom + 60, 'Terms: Payment within the due date. Goods once sold will not be taken back.', 7.5, color=GREY)
    p.text(565, ty + 70, f'For {sup["name"]}', 8.5, True, align='right')
    p.text(565, ty + 100, 'Authorised Signatory', 8, color=GREY, align='right')

    p.text(W / 2, 815, 'Synthetic sample made for the Invoice AI sandbox. Names, GSTINs, addresses and amounts are fictional.', 7, color=GREY, align='center')
    return p.pdf()


# ---------- photo and scan variants ----------


def raster(pdf_bytes, scale):
    import pypdfium2 as pdfium

    page = pdfium.PdfDocument(pdf_bytes)[0]
    return page.render(scale=scale).to_pil().convert('RGB')


def as_photo(img, seed):
    from PIL import Image, ImageDraw, ImageFilter

    rnd = random.Random(seed)
    w, h = img.size
    bg = Image.new('RGB', (int(w * 1.18), int(h * 1.12)), (92, 78, 66))  # wooden desk
    paper = img.rotate(rnd.uniform(-4, 4), expand=True, fillcolor=(92, 78, 66), resample=Image.BICUBIC)
    bg.paste(paper, ((bg.width - paper.width) // 2, (bg.height - paper.height) // 2))
    shade = Image.new('L', bg.size, 0)  # soft shadow from the phone across one corner
    ImageDraw.Draw(shade).ellipse((-bg.width // 3, -bg.height // 4, bg.width // 2, bg.height // 2), fill=70)
    bg = Image.composite(Image.new('RGB', bg.size, (0, 0, 0)), bg, shade.filter(ImageFilter.GaussianBlur(120)))
    return bg.filter(ImageFilter.GaussianBlur(0.8)).resize((bg.width * 3 // 4, bg.height * 3 // 4))


def as_scan(img, seed):
    from PIL import Image, ImageFilter

    rnd = random.Random(seed)
    grey = img.convert('L').rotate(rnd.choice([-2.4, 2.1]), expand=True, fillcolor=255, resample=Image.BICUBIC)
    noise = Image.effect_noise(grey.size, 18)
    return Image.blend(grey, noise, 0.06).filter(ImageFilter.GaussianBlur(0.4))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    built, index = {}, []
    for n, s in enumerate(SAMPLES):
        if 'copy_of' in s:
            base = next(x for x in SAMPLES if x['file'] == s['copy_of'])
            # Aditya: the same invoice redrawn in another layout (a text PDF, so the duplicate check gets a clean read).
            pdf = draw({**base, 'layout': s['layout']}, figures(base))
        else:
            base = s
            pdf = draw(s, figures(s))
        built[s['file']] = pdf
        kind = s.get('kind', 'pdf')
        path = OUT / s['file']
        if kind == 'pdf':
            path.write_bytes(pdf)
            mime = 'application/pdf'
        elif kind == 'photo':
            as_photo(raster(pdf, 2), n).save(path, 'JPEG', quality=72)
            mime = 'image/jpeg'
        elif kind == 'scan':
            as_scan(raster(pdf, 2), n).save(path, 'PNG', optimize=True)
            mime = 'image/png'
        else:  # scanned PDF: an image-only page, so the AI service has to OCR it
            as_scan(raster(pdf, 2.5), n).convert('RGB').save(path, 'PDF', resolution=180)
            mime = 'application/pdf'
        index.append({'file': s['file'], 'mimeType': mime, 'title': s['title'], 'note': s['note'], 'number': base['number']})
        print(f'{s["file"]}: {path.stat().st_size // 1024} KB')
    (OUT / 'index.json').write_text(json.dumps(index, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
