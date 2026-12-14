// Aditya: Week 4 validation engine (plan module 5). Deterministic rules only: each has an ID and a
// default severity, and returns its issues (or null when it does not apply). A rule that applies and finds
// nothing is reported as passed. Pure function: the caller loads the data (see run.js).
import { isValidGstin } from '../../utils/gstin.js';
import { wordsToNumber } from '../invoices/confidence.js';

// shortcut: tolerances and GST slabs are constants; make them company settings when the pilot CA confirms values.
export const TOLERANCE = 1; // ₹ per line and on totals
export const MAX_ROUND_OFF = 0.99;
export const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const POSSIBLE_DUPLICATE_DAYS = 7;

export const STATE_CODES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand',
  '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '99': 'Centre Jurisdiction',
};
// Older codes and spellings still printed on invoices.
const STATE_ALIASES = { '25': '26', '28': '37', orissa: '21', pondicherry: '34', daman: '26', dadra: '26', 'new delhi': '07' };
const squash = (s) => s.toLowerCase().replace(/[^a-z]/g, '');

// "Gujarat (24)", "24-Gujarat", "GUJARAT" → "24".
export function stateCodeOf(placeOfSupply) {
  if (!placeOfSupply) return null;
  const digits = placeOfSupply.match(/\b(\d{2})\b/)?.[1];
  if (digits && (STATE_CODES[digits] || STATE_ALIASES[digits])) return STATE_ALIASES[digits] ?? digits;
  const text = squash(placeOfSupply);
  const names = [...Object.entries(STATE_CODES).map(([code, name]) => [squash(name), code]), ...Object.entries(STATE_ALIASES).filter(([k]) => /\D/.test(k)).map(([k, code]) => [squash(k), code])];
  return names.filter(([name]) => text.includes(name)).sort((a, b) => b[0].length - a[0].length)[0]?.[1] ?? null;
}

const gstinState = (g) => (g && isValidGstin(g) ? (STATE_ALIASES[g.slice(0, 2)] ?? g.slice(0, 2)) : null);
const near = (a, b, tol = TOLERANCE) => Math.abs(a - b) <= tol + 1e-9;
const sum = (values) => values.reduce((a, b) => a + (b ?? 0), 0);
const money = (n) => (n === null || n === undefined ? null : Number(n).toFixed(2));
const lineField = (i, f) => `line ${i + 1} · ${f}`;
const lineTax = (item) => sum([item.igst, item.cgst, item.sgst]);

function gstinProblem(g) {
  if (!/^[0-9A-Z]{15}$/.test(g)) return 'must be 15 letters and digits';
  if (!STATE_CODES[g.slice(0, 2)] && !STATE_ALIASES[g.slice(0, 2)]) return `has an unknown state code ${g.slice(0, 2)}`;
  if (!isValidGstin(g)) return 'fails the check-digit test (likely a typo)';
  return null;
}

export const RULES = [
  {
    id: 'BASIC.REQUIRED',
    severity: 'failed',
    run: ({ inv }) =>
      ['invoice_number', 'invoice_date', 'supplier_name', 'taxable_amount', 'grand_total']
        .filter((f) => inv[f] === null)
        .map((field) => ({ field, message: 'Required field is empty' })),
  },
  {
    id: 'BASIC.DATES',
    severity: 'failed',
    run: ({ inv, today }) => {
      if (!inv.invoice_date) return null;
      const issues = [];
      if (inv.invoice_date > today) issues.push({ field: 'invoice_date', message: 'Invoice date is in the future', actual: inv.invoice_date });
      if (inv.due_date && inv.due_date < inv.invoice_date) issues.push({ field: 'due_date', message: 'Due date is before the invoice date', actual: inv.due_date, expected: `on or after ${inv.invoice_date}` });
      return issues;
    },
  },
  {
    id: 'BASIC.GSTIN',
    severity: 'failed',
    run: ({ inv }) => {
      const issues = [];
      if (!inv.supplier_gstin) issues.push({ field: 'supplier_gstin', severity: 'warning', message: 'Supplier GSTIN is empty. Fine for an unregistered supplier; otherwise add it.' });
      for (const field of ['supplier_gstin', 'buyer_gstin']) {
        const problem = inv[field] && gstinProblem(inv[field]);
        if (problem) issues.push({ field, message: `GSTIN ${problem}`, actual: inv[field] });
      }
      return issues;
    },
  },
  {
    id: 'BASIC.BUYER',
    severity: 'failed',
    run: ({ inv, company, tenantGstins }) => {
      if (!company.gstin) return null;
      if (!inv.buyer_gstin) return [{ field: 'buyer_gstin', severity: 'warning', message: 'Buyer GSTIN is empty, so the billed entity cannot be checked' }];
      if (inv.buyer_gstin === company.gstin) return [];
      const other = tenantGstins.get(inv.buyer_gstin);
      return [{ field: 'buyer_gstin', message: other ? `Billed to your other company "${other}", not this one` : 'Billed to a GSTIN that is not this company’s', expected: company.gstin, actual: inv.buyer_gstin }];
    },
  },
  {
    id: 'BASIC.NUMBERS',
    severity: 'failed',
    run: ({ inv, items }) => {
      if (inv.document_type === 'credit_note') return null;
      const issues = items.flatMap((item, i) =>
        ['quantity', 'rate', 'taxable_value'].filter((f) => item[f] !== null && item[f] < 0).map((f) => ({ field: lineField(i, f), line: i + 1, message: 'Negative value on an invoice (only credit notes may have these)', actual: item[f] })),
      );
      for (const f of ['taxable_amount', 'grand_total']) if (inv[f] !== null && inv[f] < 0) issues.push({ field: f, message: 'Negative total on an invoice', actual: money(inv[f]) });
      return issues;
    },
  },
  {
    id: 'BASIC.ITEMS',
    severity: 'failed',
    run: ({ items }) => {
      if (!items.length) return [{ field: null, severity: 'warning', message: 'No line items. Add them, or confirm this is a single-amount invoice.' }];
      return items.flatMap((item, i) => (item.description ? [] : [{ field: lineField(i, 'description'), line: i + 1, message: 'Item description is empty' }]));
    },
  },
  {
    id: 'TAX.TYPE',
    severity: 'failed',
    run: ({ inv }) => {
      const from = gstinState(inv.supplier_gstin);
      const to = stateCodeOf(inv.place_of_supply) ?? gstinState(inv.buyer_gstin);
      if (!from || !to || inv.reverse_charge) return null;
      const intra = sum([inv.cgst, inv.sgst]);
      const inter = inv.igst ?? 0;
      if (!intra && !inter) return null; // no tax charged (exempt / nil-rated)
      const where = `${STATE_CODES[from]} → ${STATE_CODES[to] ?? to}`;
      if (from === to && inter) return [{ field: 'igst', message: `Supplier and place of supply are in the same state (${STATE_CODES[from]}), so CGST + SGST is expected, not IGST`, actual: money(inter) }];
      if (from !== to && intra) return [{ field: 'cgst', message: `Inter-state supply (${where}), so IGST is expected, not CGST + SGST`, actual: money(intra) }];
      return [];
    },
  },
  {
    id: 'TAX.CGST_SGST',
    severity: 'failed',
    run: ({ inv, items }) => {
      if (!inv.cgst && !inv.sgst && !items.some((it) => it.cgst || it.sgst)) return null;
      const issues = [];
      if (!near(inv.cgst ?? 0, inv.sgst ?? 0)) issues.push({ field: 'sgst', message: 'CGST and SGST must be equal', expected: money(inv.cgst ?? 0), actual: money(inv.sgst ?? 0) });
      items.forEach((it, i) => {
        if ((it.cgst || it.sgst) && !near(it.cgst ?? 0, it.sgst ?? 0)) issues.push({ field: lineField(i, 'sgst'), line: i + 1, message: 'CGST and SGST must be equal', expected: money(it.cgst ?? 0), actual: money(it.sgst ?? 0) });
      });
      return issues;
    },
  },
  {
    id: 'TAX.LINE',
    severity: 'failed',
    run: ({ items }) => {
      const checkable = items.map((it, i) => [it, i]).filter(([it]) => it.gst_rate !== null && it.taxable_value !== null && (it.igst !== null || it.cgst !== null || it.sgst !== null));
      if (!checkable.length) return null;
      return checkable
        .filter(([it]) => !near((it.taxable_value * it.gst_rate) / 100, lineTax(it)))
        .map(([it, i]) => ({ field: lineField(i, it.igst ? 'igst' : 'cgst'), line: i + 1, message: `Tax is not ${it.gst_rate}% of the taxable value`, expected: money((it.taxable_value * it.gst_rate) / 100), actual: money(lineTax(it)) }));
    },
  },
  {
    id: 'TAX.SLAB',
    severity: 'warning',
    run: ({ items }) => {
      const rated = items.map((it, i) => [it, i]).filter(([it]) => it.gst_rate !== null);
      if (!rated.length) return null;
      return rated.filter(([it]) => !GST_SLABS.includes(Number(it.gst_rate))).map(([it, i]) => ({ field: lineField(i, 'gst_rate'), line: i + 1, message: 'Not a standard GST rate', actual: `${it.gst_rate}%` }));
    },
  },
  {
    id: 'TAX.REVERSE_CHARGE',
    severity: 'failed',
    run: ({ inv }) => {
      if (!inv.reverse_charge) return null;
      const tax = sum([inv.cgst, inv.sgst, inv.igst]);
      return tax > 0 ? [{ field: 'igst', message: 'Reverse-charge invoice, but the supplier charged GST', actual: money(tax), expected: '0.00' }] : [];
    },
  },
  {
    id: 'ARITH.LINE',
    severity: 'failed',
    run: ({ items }) => {
      const checkable = items.map((it, i) => [it, i]).filter(([it]) => it.quantity !== null && it.rate !== null && it.taxable_value !== null);
      if (!checkable.length) return null;
      return checkable
        .filter(([it]) => !near(it.quantity * it.rate - (it.discount ?? 0), it.taxable_value))
        .map(([it, i]) => ({ field: lineField(i, 'taxable_value'), line: i + 1, message: 'Quantity × rate − discount does not equal the taxable value', expected: money(it.quantity * it.rate - (it.discount ?? 0)), actual: money(it.taxable_value) }));
    },
  },
  {
    id: 'ARITH.LINES_SUM',
    severity: 'failed',
    run: ({ inv, items }) => {
      if (!items.length) return null;
      const issues = [];
      for (const [header, line] of [['taxable_amount', 'taxable_value'], ['cgst', 'cgst'], ['sgst', 'sgst'], ['igst', 'igst']]) {
        const values = items.map((it) => it[line]);
        // Taxable value must be on every line to compare; tax columns are often printed only in the footer.
        if (line === 'taxable_value' ? values.includes(null) || inv[header] === null : values.every((v) => v === null)) continue;
        const total = sum(values);
        if (!near(total, inv[header] ?? 0)) issues.push({ field: header, message: `Line items add up to a different ${header.replace('_', ' ')}`, expected: money(total), actual: money(inv[header] ?? 0) });
      }
      return issues;
    },
  },
  {
    id: 'ARITH.TOTAL',
    severity: 'failed',
    run: ({ inv }) => {
      if (inv.taxable_amount === null || inv.grand_total === null) return null;
      const expected = sum([inv.taxable_amount, inv.cgst, inv.sgst, inv.igst, inv.cess, inv.other_charges, inv.tcs, inv.round_off]);
      if (near(expected, inv.grand_total)) return [];
      // When tax columns are empty/zero but grand_total - taxable_amount matches a standard GST slab,
      // the invoice was generated with the wrong tax template (e.g. IGST columns on an intra-state supply).
      const taxSum = sum([inv.cgst, inv.sgst, inv.igst]);
      const diff = inv.grand_total - inv.taxable_amount;
      if (taxSum === 0 && inv.taxable_amount > 0 && diff > 0 && GST_SLABS.some((slab) => slab > 0 && near((inv.taxable_amount * slab) / 100, diff))) {
        return [{ field: 'grand_total', message: 'Invoices do not match: tax columns are missing or use the wrong tax type for this supply', expected: money(expected), actual: money(inv.grand_total) }];
      }
      return [{ field: 'grand_total', message: 'Taxable amount + taxes + charges + round-off does not equal the grand total', expected: money(expected), actual: money(inv.grand_total) }];
    },
  },
  {
    id: 'ARITH.ROUND_OFF',
    severity: 'warning',
    run: ({ inv }) => (inv.round_off === null ? null : Math.abs(inv.round_off) > MAX_ROUND_OFF ? [{ field: 'round_off', message: `Round-off is more than ₹${MAX_ROUND_OFF}`, actual: money(inv.round_off) }] : []),
  },
  {
    id: 'ARITH.WORDS',
    severity: 'warning',
    run: ({ inv }) => {
      const words = inv.amount_in_words && wordsToNumber(inv.amount_in_words);
      if (words === null || words === undefined || inv.grand_total === null) return null;
      return Math.abs(words - inv.grand_total) < 0.01 ? [] : [{ field: 'amount_in_words', message: 'Amount in words does not match the grand total', expected: money(inv.grand_total), actual: money(words) }];
    },
  },
  {
    id: 'DUP.IRN',
    severity: 'failed',
    run: ({ inv, duplicates }) => (inv.irn ? duplicates.irn.map((d) => ({ field: 'irn', message: `Exact duplicate: the same IRN is on invoice ${d.invoice_number ?? d.original_name}`, duplicateOf: d.id })) : null),
  },
  {
    id: 'DUP.NUMBER',
    severity: 'failed',
    run: ({ inv, duplicates }) =>
      inv.invoice_number_norm && inv.financial_year && (inv.vendor_id || inv.supplier_gstin)
        ? duplicates.number.map((d) => ({ field: 'invoice_number', message: `Duplicate: invoice ${d.invoice_number} from this supplier is already recorded for FY ${inv.financial_year}`, duplicateOf: d.id }))
        : null,
  },
  {
    id: 'DUP.POSSIBLE',
    severity: 'warning',
    run: ({ inv, duplicates }) =>
      inv.grand_total !== null && inv.invoice_date && (inv.vendor_id || inv.supplier_gstin)
        ? duplicates.possible.map((d) => ({ field: 'grand_total', message: `Possible duplicate: invoice ${d.invoice_number ?? '(no number)'} from this supplier has the same total within ${POSSIBLE_DUPLICATE_DAYS} days`, duplicateOf: d.id }))
        : null,
  },
  // Aditya: VENDOR.MATCH removed with the sandbox conversion: there is no vendor master to match against.
];

export { POSSIBLE_DUPLICATE_DAYS };

// ctx: { inv, items, company: { gstin }, tenantGstins: Map<gstin, companyName>, vendor, duplicates: { irn, number, possible }, today: 'YYYY-MM-DD' }
export function validateInvoice(ctx) {
  const results = [];
  for (const rule of RULES) {
    const issues = rule.run(ctx);
    if (issues === null) continue;
    if (!issues.length) results.push({ ruleId: rule.id, severity: 'passed' });
    for (const issue of issues) results.push({ ruleId: rule.id, severity: issue.severity ?? rule.severity, ...issue });
  }
  return {
    results,
    failed: results.filter((r) => r.severity === 'failed').length,
    warnings: results.filter((r) => r.severity === 'warning').length,
  };
}
