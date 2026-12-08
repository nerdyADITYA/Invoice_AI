// Aditya: vendor validation shared by the API and the Excel/CSV import, so both apply the same rules.
import { z } from 'zod';
import { isValidGstin } from '../../utils/gstin.js';
import { nameSchema } from '../auth/schemas.js';

// Blank strings (common in forms and spreadsheets) mean "not provided".
const blankToNull = (schema) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable().optional());
const text = (max) => blankToNull(z.string().trim().max(max));

export const vendorSchema = z.object({
  name: nameSchema,
  code: text(50),
  gstin: blankToNull(z.string().trim().toUpperCase().refine(isValidGstin, 'Invalid GSTIN')),
  address: text(500),
  contactPerson: text(200),
  email: blankToNull(z.string().trim().toLowerCase().pipe(z.email('Invalid email').max(254))),
  phone: blankToNull(z.string().trim().regex(/^[0-9+\-() ]{6,30}$/, 'Invalid phone number')),
  purchaseLedger: text(200),
  paymentTerms: text(100),
});

// GSTIN characters 1–2 are the state code and 3–12 the PAN.
export const vendorRow = (v) => ({
  name: v.name,
  code: v.code ?? null,
  gstin: v.gstin ?? null,
  pan: v.gstin ? v.gstin.slice(2, 12) : null,
  state_code: v.gstin ? v.gstin.slice(0, 2) : null,
  address: v.address ?? null,
  contact_person: v.contactPerson ?? null,
  email: v.email ?? null,
  phone: v.phone ?? null,
  purchase_ledger: v.purchaseLedger ?? null,
  payment_terms: v.paymentTerms ?? null,
});

export const toApi = (r) => ({
  id: r.id,
  name: r.name,
  code: r.code,
  gstin: r.gstin,
  pan: r.pan,
  stateCode: r.state_code,
  address: r.address,
  contactPerson: r.contact_person,
  email: r.email,
  phone: r.phone,
  purchaseLedger: r.purchase_ledger,
  paymentTerms: r.payment_terms,
  status: r.status,
});
