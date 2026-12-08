// Aditya: one processing attempt for an invoice: queued → processing → needs_review, or back to queued
// (BullMQ retries) / processing_failed after the last attempt. Extraction results are stored from Week 3.
import { scoped } from '../database/scoped.js';
import { setStatus } from '../modules/invoices/status.js';

export async function processInvoice({ invoiceId, attempt, maxAttempts }, { db, storage, extract }) {
  // System job: there is no user context, so the tenant comes from the invoice row itself.
  let invoice = await db('invoices').where('id', invoiceId).first();
  // 'processing' means an earlier attempt crashed mid-way; anything else was handled already.
  if (!invoice || !['queued', 'processing'].includes(invoice.status)) return;
  if (invoice.status === 'queued') invoice = await db.transaction((trx) => setStatus(trx, invoice, 'processing'));

  try {
    const doc = await scoped(db, invoice.tenant_id).from('documents').where('id', invoice.document_id).first();
    await extract(await storage.get(doc.storage_key), doc.mime_type);
    await db.transaction((trx) => setStatus(trx, invoice, 'needs_review'));
  } catch (err) {
    const next = attempt >= maxAttempts ? 'processing_failed' : 'queued';
    await db.transaction((trx) => setStatus(trx, invoice, next, { error: String(err.message).slice(0, 500) }));
    throw err;
  }
}

// Calls the internal AI service with the document bytes.
export const aiServiceClient = ({ url, token }) =>
  async function extract(buffer, mimeType) {
    const res = await fetch(`${url}/internal/v1/extract-invoice`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType },
      body: buffer,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`AI service returned ${res.status}`);
    return res.json();
  };
