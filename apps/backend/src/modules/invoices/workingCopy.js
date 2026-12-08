// Aditya: Week 4 — helpers that write the invoice working copy, shared by the extraction job and the edit API.
import { scoped } from '../../database/scoped.js';
import { uuidv7 } from '../../utils/ids.js';
import { financialYear, normaliseInvoiceNumber } from './fields.js';

// Duplicate-detection key columns, recomputed whenever the number or date changes.
export const keyParts = (values) => ({ invoice_number_norm: normaliseInvoiceNumber(values.invoice_number), financial_year: financialYear(values.invoice_date) });

// Replaces all line items, in the given order. Items keep their id when they have one.
export async function replaceItems(trx, tenantId, companyId, invoiceId, items) {
  const t = scoped(trx, tenantId);
  await t.from('invoice_items').where('invoice_id', invoiceId).delete();
  if (items.length) {
    await t.insert('invoice_items', items.map(({ id, ...item }, i) => ({ id: id ?? uuidv7(), company_id: companyId, invoice_id: invoiceId, position: i + 1, ...item })));
  }
}
