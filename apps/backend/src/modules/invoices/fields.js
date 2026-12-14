// Aditya: Week 4 — one definition of the editable invoice fields (header and line items), matching the
// extraction schema. The edit API, the copy from extraction and the validation engine all read it.
import { z } from 'zod';

// type → [zod value schema, how the DB value is stored]
const TEXT = (max) => ({ type: 'text', schema: z.string().trim().max(max) });
const AMOUNT = { type: 'amount', schema: z.number().finite().gt(-1e15).lt(1e15) };
const QTY = { type: 'quantity', schema: z.number().finite().gt(-1e13).lt(1e13) };
const RATE_PCT = { type: 'percent', schema: z.number().min(0).max(100) };
const DATE = { type: 'date', schema: z.iso.date() };

export const HEADER_FIELDS = {
  document_type: { type: 'enum', schema: z.enum(['invoice', 'credit_note', 'debit_note']) },
  irn: TEXT(64),
  ack_number: TEXT(30),
  ack_date: DATE,
  reverse_charge: { type: 'bool', schema: z.boolean() },
  original_invoice_number: TEXT(100),
  supplier_name: TEXT(200),
  supplier_gstin: { type: 'text', schema: z.string().trim().toUpperCase().max(15) },
  supplier_address: TEXT(500),
  supplier_state: TEXT(100),
  buyer_name: TEXT(200),
  buyer_gstin: { type: 'text', schema: z.string().trim().toUpperCase().max(15) },
  buyer_address: TEXT(500),
  place_of_supply: TEXT(100),
  invoice_number: TEXT(100),
  invoice_date: DATE,
  due_date: DATE,
  po_number: TEXT(100),
  payment_terms: TEXT(100),
  currency: { type: 'text', schema: z.string().trim().toUpperCase().length(3) },
  subtotal: AMOUNT,
  discount: AMOUNT,
  taxable_amount: AMOUNT,
  cgst: AMOUNT,
  sgst: AMOUNT,
  igst: AMOUNT,
  cess: AMOUNT,
  other_charges: AMOUNT,
  tcs: AMOUNT,
  round_off: AMOUNT,
  grand_total: AMOUNT,
  amount_in_words: TEXT(300),
};

export const ITEM_FIELDS = {
  description: TEXT(500),
  hsn_sac: TEXT(20),
  quantity: QTY,
  unit: TEXT(20),
  rate: QTY,
  discount: AMOUNT,
  taxable_value: AMOUNT,
  gst_rate: RATE_PCT,
  cgst: AMOUNT,
  sgst: AMOUNT,
  igst: AMOUNT,
  cess: AMOUNT,
  total: AMOUNT,
};

// Blank text means "not on the invoice"; every field can be cleared with null.
const nullable = (schema) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable());
const objectOf = (fields) => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, nullable(f.schema)]));

export const headerPatchSchema = z.object(objectOf(HEADER_FIELDS)).partial().strict();
export const itemSchema = z.object({ id: z.string().max(36).optional(), ...objectOf(ITEM_FIELDS) }).partial().strict();

// DB rows → plain API values (mysql2 returns DECIMAL as strings and DATE as Date).
export function fromDb(fields, row) {
  return Object.fromEntries(
    Object.entries(fields).map(([k, f]) => {
      const v = row[k];
      if (v === null || v === undefined) return [k, null];
      if (f.type === 'amount' || f.type === 'quantity' || f.type === 'percent') return [k, Number(v)];
      if (f.type === 'date') return [k, v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)];
      if (f.type === 'bool') return [k, Boolean(v)];
      return [k, v];
    }),
  );
}

// Extraction output ({ field: { value, … } }) → values that fit the columns; anything invalid is dropped to null
// so a bad AI value never blocks saving the rest (validation will report the missing field).
export function fromExtraction(fields, extracted) {
  return Object.fromEntries(
    Object.entries(fields).map(([k, f]) => {
      let raw = extracted?.[k]?.value ?? null;
      if (typeof raw === 'string' && f.type === 'text' && f.schema.maxLength) raw = raw.trim().slice(0, f.schema.maxLength);
      // Aditya: the model sometimes writes float noise (12.000000000000002) that would fail the GST-slab check.
      if (typeof raw === 'number' && f.type === 'percent') raw = Math.round(raw * 1000) / 1000;
      const parsed = nullable(f.schema).safeParse(raw);
      return [k, parsed.success ? parsed.data : null];
    }),
  );
}

// FY key for duplicate detection: April–March, e.g. 2026-12-05 → "2026-27".
export function financialYear(isoDate) {
  if (!isoDate) return null;
  const [y, m] = isoDate.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

// "INV/0042-a" and "inv 42 A" are the same number: case, spaces, separators and leading zeros are ignored.
// Leading zeros are dropped per segment ("27/0412" = "27 412") and after letters ("INV0042" = "INV42").
export const normaliseInvoiceNumber = (n) =>
  n
    ? n
        .toUpperCase()
        .split(/[\s/\-_.]+/)
        .map((part) => part.replace(/^0+(?=\d)/, '').replace(/(\D)0+(?=\d)/g, '$1'))
        .join('') || null
    : null;
