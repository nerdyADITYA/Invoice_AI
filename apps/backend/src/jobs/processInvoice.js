// Aditya: one processing attempt for an invoice: queued → processing → needs_review, or back to queued
// (BullMQ retries) / processing_failed after the last attempt. Week 3: each successful run is stored as an
// immutable extraction version with check-based confidence, and the invoice gets its headline values.
import http from 'node:http';
import https from 'node:https';
import { scoped } from '../database/scoped.js';
import { scoreExtraction } from '../modules/invoices/confidence.js';
import { fromExtraction, HEADER_FIELDS, ITEM_FIELDS } from '../modules/invoices/fields.js';
import { setStatus } from '../modules/invoices/status.js';
import { keyParts, replaceItems } from '../modules/invoices/workingCopy.js';
import { runValidation } from '../modules/validations/run.js';
import { matchVendor } from '../modules/vendors/match.js';
import { uuidv7 } from '../utils/ids.js';

export async function processInvoice({ invoiceId, attempt, maxAttempts }, { db, storage, extract }) {
  // System job: there is no user context, so the tenant comes from the invoice row itself.
  let invoice = await db('invoices').where('id', invoiceId).first();
  // 'processing' means an earlier attempt crashed mid-way; anything else was handled already.
  if (!invoice || !['queued', 'processing'].includes(invoice.status)) return;
  if (invoice.status === 'queued') invoice = await db.transaction((trx) => setStatus(trx, invoice, 'processing'));

  try {
    const t = scoped(db, invoice.tenant_id);
    const doc = await t.from('documents').where('id', invoice.document_id).first();
    const result = await extract(await storage.get(doc.storage_key), doc.mime_type);
    const vendors = await t.from('vendors').where('company_id', invoice.company_id).select('id', 'name', 'gstin', 'status');
    const vendorGstins = new Set(vendors.filter((v) => v.gstin).map((v) => v.gstin));
    const { gstin: companyGstin } = await t.from('companies').where('id', invoice.company_id).first('gstin');
    const confidence = scoreExtraction(result, { vendorGstins, companyGstin });
    // Aditya: Week 4 — the extraction becomes the editable working copy (header columns + invoice_items).
    const values = fromExtraction(HEADER_FIELDS, result.header);
    const items = result.lineItems.map((item) => fromExtraction(ITEM_FIELDS, item));
    const { vendor } = matchVendor(vendors, { gstin: values.supplier_gstin, name: values.supplier_name });

    await db.transaction(async (trx) => {
      const ts = scoped(trx, invoice.tenant_id);
      const [{ latest }] = await ts.from('extractions').where('invoice_id', invoice.id).max({ latest: 'version' });
      const extractionId = uuidv7();
      await ts.insert('extractions', {
        id: extractionId,
        company_id: invoice.company_id,
        invoice_id: invoice.id,
        version: (latest ?? 0) + 1,
        input_sha256: doc.sha256,
        text_methods: result.engine.text.join(','),
        llm_provider: result.engine.llm,
        model: result.engine.model,
        prompt_version: result.engine.promptVersion,
        output: JSON.stringify({ header: result.header, lineItems: result.lineItems, confidence, qrFound: result.qrFound, pageCount: result.pageCount, pagesRead: result.pagesRead }),
        input_tokens: result.usage.inputTokens,
        output_tokens: result.usage.outputTokens,
        // shortcut: local model, so no per-token charge; add provider pricing here when a cloud LLM/OCR is configured.
        cost_inr: 0,
        duration_ms: result.usage.durationMs,
      });
      // A re-extraction replaces the working copy (the user confirmed this); a vendor already picked by a user is kept.
      const current = await ts.from('invoices').where('id', invoice.id).first('vendor_id', 'row_version');
      await ts.from('invoices').where('id', invoice.id).update({
        extraction_id: extractionId,
        ...values,
        ...keyParts(values),
        vendor_id: current.vendor_id ?? vendor?.id ?? null,
        row_version: current.row_version + 1,
      });
      await replaceItems(trx, invoice.tenant_id, invoice.company_id, invoice.id, items);
      await runValidation(trx, invoice.tenant_id, invoice.id);
      await setStatus(trx, invoice, 'needs_review');
    });
  } catch (err) {
    // An unreadable document fails at once: retrying the same bytes cannot help.
    const final = attempt >= maxAttempts || err.name === 'UnrecoverableError';
    await db.transaction((trx) => setStatus(trx, invoice, final ? 'processing_failed' : 'queued', { error: String(err.message).slice(0, 500) }));
    throw err;
  }
}

// Calls the internal AI service with the document bytes. 422 means the document itself can't be read.
// Aditya: uses node:http instead of fetch because fetch drops a request after 5 minutes without response
// headers, well before aiServiceTimeoutMs; on a busy CPU-only model an invoice can wait longer than that.
export const aiServiceClient = ({ url, token, timeoutMs }) =>
  async function extract(buffer, mimeType) {
    const { status, body } = await postBuffer(`${url}/internal/v1/extract-invoice`, buffer, { Authorization: `Bearer ${token}`, 'Content-Type': mimeType }, timeoutMs);
    const json = () => {
      try {
        return JSON.parse(body);
      } catch {
        return null;
      }
    };
    if (status < 200 || status >= 300) {
      const detail = json()?.detail;
      const err = new Error(detail && status === 422 ? `Could not read the document: ${detail}` : `AI service returned ${status}`);
      if (status === 422) err.name = 'UnrecoverableError'; // BullMQ skips remaining attempts for this name
      throw err;
    }
    const result = json();
    if (!result) throw new Error('AI service returned invalid JSON');
    return result;
  };

function postBuffer(target, buffer, headers, timeoutMs) {
  const { request } = target.startsWith('https:') ? https : http;
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const req = request(target, { method: 'POST', headers: { ...headers, 'Content-Length': buffer.length }, signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', (err) => reject(signal.aborted ? new Error(`AI service did not answer within ${Math.round(timeoutMs / 1000)} s`) : err));
    req.end(buffer);
  });
}
