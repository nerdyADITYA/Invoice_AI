// Aditya: check-based field confidence (plan module 4, "Confidence"). The LLM's own confidence is not
// used; each field starts from where its value came from and is raised or lowered by deterministic checks.
// Levels: verified (e-invoice QR) > high > medium > low. Absent values get no level.
import { isValidGstin } from '../../utils/gstin.js';

const RAISE = { low: 'medium', medium: 'high' };
const TOLERANCE = 1; // rupees; invoices round to the rupee
const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
const val = (f) => f?.value ?? null;

// Default answers need no evidence on the page, so they get no level instead of a false "low".
const DEFAULTS = { currency: 'INR', reverse_charge: false };

export function scoreExtraction({ header, lineItems }, { vendorGstins = new Set(), companyGstin = null } = {}) {
  const level = (f) => (val(f) === null ? null : f.source === 'qr' ? 'verified' : f.bbox ? 'medium' : 'low');
  const h = Object.fromEntries(Object.entries(header).map(([k, f]) => [k, val(f) === DEFAULTS[k] ? null : level(f)]));
  const lines = lineItems.map((item) => Object.fromEntries(Object.entries(item).map(([k, f]) => [k, level(f)])));

  // Check outcome for a group of fields: pass raises each present one, fail marks it low (QR values stay verified).
  const apply = (target, keys, pass) => {
    for (const k of keys) {
      if (target[k] === null || target[k] === undefined || target[k] === 'verified') continue;
      target[k] = pass ? (RAISE[target[k]] ?? target[k]) : 'low';
    }
  };

  for (const [key, known] of [['supplier_gstin', (g) => vendorGstins.has(g)], ['buyer_gstin', (g) => g === companyGstin]]) {
    const g = val(header[key]);
    if (g === null || h[key] === 'verified') continue;
    h[key] = !isValidGstin(g) ? 'low' : known(g) ? 'high' : h[key];
  }

  lineItems.forEach((item, i) => {
    const [qty, rate, taxable] = [val(item.quantity), val(item.rate), val(item.taxable_value)];
    if (qty !== null && rate !== null && taxable !== null) apply(lines[i], ['quantity', 'rate', 'taxable_value'], near(qty * rate - (val(item.discount) ?? 0), taxable));
    // Line tax = taxable × GST rate (IGST, or CGST + SGST).
    const gstRate = val(item.gst_rate);
    const tax = ['igst', 'cgst', 'sgst'].reduce((sum, k) => sum + (val(item[k]) ?? 0), 0);
    if (gstRate !== null && taxable !== null && tax > 0) apply(lines[i], ['gst_rate', 'igst', 'cgst', 'sgst'], near((taxable * gstRate) / 100, tax));
  });

  const taxable = val(header.taxable_amount);
  const lineTaxables = lineItems.map((item) => val(item.taxable_value));
  if (taxable !== null && lineTaxables.length && !lineTaxables.includes(null)) {
    const pass = near(lineTaxables.reduce((a, b) => a + b, 0), taxable);
    apply(h, ['taxable_amount'], pass);
    lines.forEach((l) => apply(l, ['taxable_value'], pass));
  }

  const parts = ['taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off'];
  const total = val(header.grand_total);
  if (taxable !== null && total !== null) {
    apply(h, [...parts, 'grand_total'], near(parts.reduce((sum, k) => sum + (val(header[k]) ?? 0), 0), total));
  }

  const inWords = val(header.amount_in_words);
  if (inWords !== null && total !== null) {
    const words = wordsToNumber(inWords);
    if (words !== null) apply(h, ['grand_total', 'amount_in_words'], Math.abs(words - total) < 0.01);
  }

  const all = [...Object.values(h), ...lines.flatMap(Object.values)];
  return { header: h, lineItems: lines, lowCount: all.filter((l) => l === 'low').length };
}

const NUMBERS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES = { thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6, crore: 1e7, crores: 1e7 };

function parseWords(text) {
  let total = 0;
  let current = 0;
  let seen = false;
  for (const word of text.replace(/[^a-z]+/g, ' ').trim().split(' ')) {
    if (word in NUMBERS) {
      current += NUMBERS[word];
      seen = true;
    } else if (word === 'hundred') current *= 100;
    else if (word in SCALES) {
      total += current * SCALES[word];
      current = 0;
    }
  }
  return seen ? total + current : null;
}

// "Rupees Two Lakh Twenty Two Thousand Seventy Six and Fifty Paise Only" → 222076.5 (Indian numbering).
export function wordsToNumber(text) {
  const lower = text.toLowerCase();
  if (!lower.includes('paise')) return parseWords(lower);
  const cut = lower.lastIndexOf(' and ');
  if (cut < 0) return parseWords(lower.replace(/paise.*/, ''));
  const rupees = parseWords(lower.slice(0, cut));
  return rupees === null ? null : rupees + (parseWords(lower.slice(cut)) ?? 0) / 100;
}
