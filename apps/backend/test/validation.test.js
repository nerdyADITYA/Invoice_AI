// Aditya: Week 4 table-driven tests for the validation engine (plan 8.3: GSTIN, place of supply, tax,
// arithmetic, duplicates incl. the FY boundary) plus vendor matching and invoice-number normalisation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialYear, normaliseInvoiceNumber } from '../src/modules/invoices/fields.js';
import { stateCodeOf, validateInvoice } from '../src/modules/validations/engine.js';
import { matchVendor, nameSimilarity } from '../src/modules/vendors/match.js';

const SUPPLIER = '27AAPFU0939F1ZV'; // Maharashtra
const BUYER = '24AAACK1234M1ZR'; // Gujarat
const OTHER_COMPANY = '27AABCS1429B1ZU';

// A clean inter-state invoice: 2 lines, IGST 18%.
const base = () => ({
  inv: {
    id: 'self', vendor_id: 'v1', document_type: 'invoice', reverse_charge: false, irn: null,
    supplier_name: 'Shree Ganesh Steels', supplier_gstin: SUPPLIER, buyer_gstin: BUYER, place_of_supply: 'Gujarat (24)',
    invoice_number: 'SGS/0412', invoice_number_norm: 'SGS412', financial_year: '2026-27', invoice_date: '2026-12-05', due_date: '2027-01-04',
    taxable_amount: 188200, cgst: null, sgst: null, igst: 33876, cess: null, other_charges: null, tcs: null, round_off: null,
    grand_total: 222076, amount_in_words: 'Rupees Two Lakh Twenty Two Thousand Seventy Six Only',
  },
  items: [
    { description: 'MS Plate', quantity: 2.5, rate: 52000, discount: null, taxable_value: 130000, gst_rate: 18, igst: 23400, cgst: null, sgst: null },
    { description: 'MS Angle', quantity: 1.2, rate: 48500, discount: null, taxable_value: 58200, gst_rate: 18, igst: 10476, cgst: null, sgst: null },
  ],
  company: { gstin: BUYER },
  tenantGstins: new Map([[BUYER, 'Kadia Engg'], [OTHER_COMPANY, 'Kadia Plant 2']]),
  vendor: { name: 'Shree Ganesh Steels', gstin: SUPPLIER, status: 'active' },
  duplicates: { irn: [], number: [], possible: [] },
  today: '2026-12-08',
});

const issues = (ctx) => validateInvoice(ctx).results.filter((r) => r.severity !== 'passed');

test('a clean invoice passes every rule', () => {
  const result = validateInvoice(base());
  assert.deepEqual(issues(base()), []);
  assert.equal(result.failed, 0);
  assert.ok(result.results.length >= 15);
});

const cases = [
  ['missing invoice number', (c) => (c.inv.invoice_number = null), 'BASIC.REQUIRED', 'failed', 'invoice_number'],
  ['future date', (c) => (c.inv.invoice_date = '2026-12-09'), 'BASIC.DATES', 'failed', 'invoice_date'],
  ['due before invoice date', (c) => (c.inv.due_date = '2026-12-01'), 'BASIC.DATES', 'failed', 'due_date'],
  ['GSTIN check digit', (c) => (c.inv.supplier_gstin = '27AAPFU0939F1ZX'), 'BASIC.GSTIN', 'failed', 'supplier_gstin'],
  ['GSTIN unknown state', (c) => (c.inv.buyer_gstin = '00AAPFU0939F1ZV'), 'BASIC.GSTIN', 'failed', 'buyer_gstin'],
  ['unregistered supplier', (c) => ((c.inv.supplier_gstin = null), (c.vendor.gstin = null)), 'BASIC.GSTIN', 'warning', 'supplier_gstin'],
  ['billed to another company', (c) => (c.inv.buyer_gstin = OTHER_COMPANY), 'BASIC.BUYER', 'failed', 'buyer_gstin'],
  ['negative quantity on an invoice', (c) => ((c.items[0].quantity = -2.5), (c.items[0].taxable_value = -130000)), 'BASIC.NUMBERS', 'failed', 'line 1 · quantity'],
  ['missing description', (c) => (c.items[1].description = null), 'BASIC.ITEMS', 'failed', 'line 2 · description'],
  ['IGST on an intra-state supply', (c) => (c.inv.place_of_supply = 'Maharashtra'), 'TAX.TYPE', 'failed', 'igst'],
  ['CGST + SGST on an inter-state supply', (c) => Object.assign(c.inv, { igst: null, cgst: 16938, sgst: 16938 }) && c.items.forEach((it) => Object.assign(it, { cgst: it.igst / 2, sgst: it.igst / 2, igst: null })), 'TAX.TYPE', 'failed', 'cgst'],
  ['CGST ≠ SGST', (c) => ((c.inv.place_of_supply = 'Maharashtra'), Object.assign(c.inv, { igst: null, cgst: 16938, sgst: 16000 })), 'TAX.CGST_SGST', 'failed', 'sgst'],
  ['line tax not 18%', (c) => (c.items[0].igst = 23000), 'TAX.LINE', 'failed', 'line 1 · igst'],
  ['non-standard GST rate', (c) => ((c.items[0].gst_rate = 17), (c.items[0].igst = 22100)), 'TAX.SLAB', 'warning', 'line 1 · gst_rate'],
  ['reverse charge with tax', (c) => (c.inv.reverse_charge = true), 'TAX.REVERSE_CHARGE', 'failed', 'igst'],
  ['qty × rate ≠ taxable', (c) => (c.items[1].rate = 48000), 'ARITH.LINE', 'failed', 'line 2 · taxable_value'],
  ['lines ≠ header taxable', (c) => (c.inv.taxable_amount = 190000), 'ARITH.LINES_SUM', 'failed', 'taxable_amount'],
  ['total does not add up', (c) => (c.inv.grand_total = 222176), 'ARITH.TOTAL', 'failed', 'grand_total'],
  ['round-off too big', (c) => ((c.inv.round_off = 1.5), (c.inv.grand_total = 222077.5)), 'ARITH.ROUND_OFF', 'warning', 'round_off'],
  ['words ≠ total', (c) => (c.inv.amount_in_words = 'Rupees Two Lakh Only'), 'ARITH.WORDS', 'warning', 'amount_in_words'],
  ['same IRN elsewhere', (c) => ((c.inv.irn = 'abc'), (c.duplicates.irn = [{ id: 'x', invoice_number: 'SGS/412' }])), 'DUP.IRN', 'failed', 'irn'],
  ['same number in FY', (c) => (c.duplicates.number = [{ id: 'x', invoice_number: 'SGS-412' }]), 'DUP.NUMBER', 'failed', 'invoice_number'],
  ['same total within a week', (c) => (c.duplicates.possible = [{ id: 'x', invoice_number: 'SGS/0413' }]), 'DUP.POSSIBLE', 'warning', 'grand_total'],
  ['unknown vendor', (c) => (c.vendor = null), 'VENDOR.MATCH', 'warning', 'vendor'],
  ['vendor GSTIN differs', (c) => (c.vendor.gstin = '27AAACR5055K1Z7'), 'VENDOR.MATCH', 'failed', 'supplier_gstin'],
];

for (const [name, change, ruleId, severity, field] of cases) {
  test(`rule ${ruleId}: ${name}`, () => {
    const ctx = base();
    change(ctx);
    const found = issues(ctx).find((r) => r.ruleId === ruleId && r.field === field);
    assert.ok(found, `expected ${ruleId} on ${field}; got ${JSON.stringify(issues(ctx))}`);
    assert.equal(found.severity, severity);
  });
}

test('credit notes may carry negative values', () => {
  const ctx = base();
  ctx.inv.document_type = 'credit_note';
  ctx.items[0].quantity = -2.5;
  assert.equal(issues(ctx).filter((r) => r.ruleId === 'BASIC.NUMBERS').length, 0);
});

test('tax columns printed only in the footer are not compared line by line', () => {
  const ctx = base();
  ctx.items.forEach((it) => Object.assign(it, { igst: null }));
  assert.deepEqual(issues(ctx), []);
});

test('place of supply, FY key and invoice-number normalisation', () => {
  assert.equal(stateCodeOf('Gujarat (24)'), '24');
  assert.equal(stateCodeOf('24-GUJARAT'), '24');
  assert.equal(stateCodeOf('Andhra Pradesh'), '37');
  assert.equal(stateCodeOf('Orissa'), '21');
  assert.equal(stateCodeOf('New Delhi'), '07');
  assert.equal(stateCodeOf('Somewhere'), null);
  assert.equal(financialYear('2027-03-31'), '2026-27');
  assert.equal(financialYear('2027-04-01'), '2027-28');
  assert.equal(normaliseInvoiceNumber('INV/0042-a'), normaliseInvoiceNumber('inv 42 A'));
  assert.notEqual(normaliseInvoiceNumber('INV/42'), normaliseInvoiceNumber('INV/420'));
  assert.equal(normaliseInvoiceNumber('SGS/26-27/0412'), normaliseInvoiceNumber('sgs 26-27 412'));
  assert.equal(normaliseInvoiceNumber('000'), '0');
});

test('vendor matching: exact GSTIN links, similar names only suggest', () => {
  const vendors = [
    { id: '1', name: 'Shree Ganesh Steels Pvt Ltd', gstin: SUPPLIER, status: 'active' },
    { id: '2', name: 'Ganesh Steel Traders', gstin: null, status: 'active' },
    { id: '3', name: 'M/s Shree Ganesh Steels', gstin: null, status: 'active' },
    { id: '4', name: 'Shree Ganesh Steels', gstin: null, status: 'inactive' },
  ];
  assert.equal(matchVendor(vendors, { gstin: SUPPLIER, name: 'x' }).vendor.id, '1');
  const { vendor, suggestions } = matchVendor(vendors, { gstin: null, name: 'SHREE GANESH STEELS PRIVATE LIMITED' });
  assert.equal(vendor, null);
  assert.deepEqual(suggestions.map((s) => s.id), ['1', '3']); // inactive and weak matches left out
  assert.ok(nameSimilarity('ABC Industries', 'XYZ Traders') === 0);
});
