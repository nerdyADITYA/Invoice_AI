// Aditya: Week 3 tests for check-based confidence and the Indian amount-in-words parser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreExtraction, wordsToNumber } from '../src/modules/invoices/confidence.js';

const f = (value, { source = 'text', bbox = [0, 0, 0.1, 0.1] } = {}) => ({ value, source, page: bbox ? 1 : null, bbox });
const missing = { value: null, source: null, page: null, bbox: null };

const good = () => ({
  header: {
    supplier_gstin: f('27AAPFU0939F1ZV'),
    buyer_gstin: f('24AAACK1234M1Z5', { bbox: null }),
    invoice_number: f('INV-1', { source: 'qr' }),
    taxable_amount: f(188200),
    igst: f(33876),
    cgst: missing,
    round_off: missing,
    grand_total: f(222076),
    amount_in_words: f('Rupees Two Lakh Twenty Two Thousand Seventy Six Only'),
    supplier_name: f('Shree Ganesh Steels', { bbox: null }),
    currency: f('INR', { bbox: null }),
    reverse_charge: f(false, { bbox: null }),
  },
  lineItems: [
    { quantity: f(2.5, { bbox: null }), rate: f(52000), discount: missing, taxable_value: f(130000), gst_rate: f(18, { bbox: null }), igst: f(23400) },
    { quantity: f(1.2, { bbox: null }), rate: f(48500), discount: missing, taxable_value: f(58200) },
  ],
});

test('values that add up and are found on the page score high; QR stays verified', () => {
  const c = scoreExtraction(good(), { vendorGstins: new Set(['27AAPFU0939F1ZV']), companyGstin: 'X' });
  assert.equal(c.header.invoice_number, 'verified');
  assert.equal(c.header.supplier_gstin, 'high'); // valid checksum + in vendor master
  assert.equal(c.header.grand_total, 'high'); // sum and words both agree
  assert.equal(c.header.amount_in_words, 'high');
  assert.equal(c.header.taxable_amount, 'high');
  assert.equal(c.header.cgst, null); // absent
  assert.equal(c.header.supplier_name, 'low'); // not found on the page, no check covers it
  assert.equal(c.lineItems[0].quantity, 'medium'); // qty × rate = taxable raises it from low
  assert.equal(c.lineItems[0].taxable_value, 'high');
  assert.equal(c.lineItems[0].gst_rate, 'medium'); // 130000 × 18% = 23400 raises it from low
  assert.equal(c.header.currency, null); // default value, nothing to check
  assert.equal(c.header.reverse_charge, null);
});

test('failed arithmetic and bad GSTINs score low', () => {
  const x = good();
  x.header.grand_total = f(999999);
  x.header.supplier_gstin = f('27AAPFU0939F1ZX'); // wrong check digit
  x.lineItems[1].taxable_value = f(60000);
  const c = scoreExtraction(x);
  assert.equal(c.header.grand_total, 'low');
  assert.equal(c.header.amount_in_words, 'low');
  assert.equal(c.header.supplier_gstin, 'low');
  assert.equal(c.header.taxable_amount, 'low'); // lines no longer sum to it
  assert.equal(c.lineItems[1].rate, 'low');
  assert.equal(c.header.invoice_number, 'verified');
  assert.ok(c.lowCount >= 6);
});

test('amount in words, Indian numbering', () => {
  assert.equal(wordsToNumber('Rupees Two Lakh Twenty Two Thousand Seventy Six Only'), 222076);
  assert.equal(wordsToNumber('INR One Crore Five Lakh Three Hundred and Two Only'), 10500302);
  assert.equal(wordsToNumber('Rupees Nine Hundred Ninety Nine and Fifty Paise Only'), 999.5);
  assert.equal(wordsToNumber('Forty-Five Thousand Rupees Only'), 45000);
  assert.equal(wordsToNumber('Only'), null);
});
