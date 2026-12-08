// Aditya: Week 4 — loads an invoice with everything the rules need (company GSTINs, vendor, possible
// duplicates), runs the validation engine and stores the latest results on the invoice.
// shortcut: only the latest run is kept (earlier runs are in the audit log as counts); add validation_runs if history is needed.
import { scoped } from '../../database/scoped.js';
import { fromDb, HEADER_FIELDS, ITEM_FIELDS } from '../invoices/fields.js';
import { POSSIBLE_DUPLICATE_DAYS, validateInvoice } from './engine.js';

// Dates are compared in Indian time, where the invoices are issued.
export const todayInIndia = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const shiftDays = (iso, days) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);

export async function loadInvoice(trx, tenantId, invoiceId) {
  const t = scoped(trx, tenantId);
  const row = await t.from('invoices').where('id', invoiceId).first();
  const items = await t.from('invoice_items').where('invoice_id', invoiceId).orderBy('position');
  return { row, inv: { ...fromDb(HEADER_FIELDS, row), id: row.id, vendor_id: row.vendor_id, invoice_number_norm: row.invoice_number_norm, financial_year: row.financial_year }, items };
}

export async function findDuplicates(trx, tenantId, companyId, inv) {
  const others = () => scoped(trx, tenantId).from('invoices').where('company_id', companyId).whereNot('id', inv.id).select('id', 'invoice_number');
  const sameSupplier = (q) =>
    q.where((w) => {
      if (inv.vendor_id) w.orWhere('vendor_id', inv.vendor_id);
      if (inv.supplier_gstin) w.orWhere('supplier_gstin', inv.supplier_gstin);
    });
  const hasSupplier = inv.vendor_id || inv.supplier_gstin;
  return {
    irn: inv.irn ? await others().where('irn', inv.irn) : [],
    number:
      hasSupplier && inv.invoice_number_norm && inv.financial_year
        ? await others().where({ invoice_number_norm: inv.invoice_number_norm, financial_year: inv.financial_year }).modify(sameSupplier)
        : [],
    possible:
      hasSupplier && inv.grand_total !== null && inv.invoice_date
        ? await others()
            .where('grand_total', inv.grand_total)
            .whereBetween('invoice_date', [shiftDays(inv.invoice_date, -POSSIBLE_DUPLICATE_DAYS), shiftDays(inv.invoice_date, POSSIBLE_DUPLICATE_DAYS)])
            .where((w) => w.whereNull('invoice_number_norm').orWhereNot('invoice_number_norm', inv.invoice_number_norm ?? ''))
            .modify(sameSupplier)
        : [],
  };
}

export async function runValidation(trx, tenantId, invoiceId, now = new Date()) {
  const t = scoped(trx, tenantId);
  const { row, inv, items } = await loadInvoice(trx, tenantId, invoiceId);
  const companies = await t.from('companies').select('id', 'name', 'gstin');
  const company = companies.find((c) => c.id === row.company_id);
  const vendor = row.vendor_id ? await t.from('vendors').where('id', row.vendor_id).first() : null;
  const validation = validateInvoice({
    inv,
    items: items.map((it) => fromDb(ITEM_FIELDS, it)),
    company,
    tenantGstins: new Map(companies.filter((c) => c.gstin).map((c) => [c.gstin, c.name])),
    vendor,
    duplicates: await findDuplicates(trx, tenantId, row.company_id, inv),
    today: todayInIndia(now),
  });
  await t.from('invoices').where('id', invoiceId).update({ validation: JSON.stringify(validation), validated_at: now });
  return validation;
}
