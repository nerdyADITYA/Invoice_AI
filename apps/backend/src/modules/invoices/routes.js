// Aditya: invoice intake (plan module 3). Upload = one file as the raw request body (bulk upload sends
// one request per file, so each file gets its own result). Each file is type-checked by content,
// fingerprinted for exact duplicates, malware-scanned, stored immutably, then queued for processing.
import { createHash } from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { audit } from '../audit/audit.js';
import { detectFileType } from '../documents/fileType.js';
import { setStatus } from './status.js';

export const invoiceRoutes = Router();

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const STATUSES = ['queued', 'processing', 'needs_review', 'processing_failed'];

const toApi = (r) => ({
  id: r.id,
  status: r.status,
  lastError: r.last_error,
  vendor: r.vendor_id ? { id: r.vendor_id, name: r.vendor_name } : null,
  document: { id: r.document_id, name: r.original_name, mimeType: r.mime_type, sizeBytes: r.size_bytes },
  // Aditya: Week 3 headline values from the latest extraction, for the list and detail header.
  invoiceNumber: r.invoice_number,
  invoiceDate: r.invoice_date instanceof Date ? r.invoice_date.toISOString().slice(0, 10) : r.invoice_date,
  supplierName: r.supplier_name,
  supplierGstin: r.supplier_gstin,
  grandTotal: r.grand_total === null ? null : Number(r.grand_total),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const invoiceQuery = (trx, ctx) =>
  scoped(trx, ctx.tenantId)
    .from('invoices as i')
    .join('documents as d', 'd.id', 'i.document_id')
    .leftJoin('vendors as v', 'v.id', 'i.vendor_id')
    .where('i.company_id', ctx.companyId)
    .select('i.*', 'd.original_name', 'd.mime_type', 'd.size_bytes', 'd.storage_key', 'v.name as vendor_name');

// Header values are ASCII, so the client URL-encodes the name; strip any path and control characters.
function fileNameFrom(req, ext) {
  let name = '';
  try {
    name = decodeURIComponent(req.get('X-File-Name') ?? '');
  } catch {
    /* fall back to a generated name */
  }
  name = name.split(/[\\/]/).pop().replace(/[\x00-\x1f"]/g, '').trim().slice(0, 255);
  return name || `invoice.${ext}`;
}

// If Redis is unavailable the invoice is marked failed, so the user sees it and can retry.
async function enqueue(app, invoice, ip) {
  try {
    await app.locals.queue.enqueue(invoice.id);
  } catch (err) {
    console.error('Enqueue failed', invoice.id, err.message);
    await db.transaction((trx) => setStatus(trx, invoice, 'processing_failed', { ip, error: 'Could not queue for processing. Retry shortly.' }));
    return 'processing_failed';
  }
  return invoice.status;
}

invoiceRoutes.post('/upload', requirePermission('invoices.upload'), express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
  const { tenantId, companyId, userId, ip } = req.ctx;
  const { storage, scanFile } = req.app.locals;
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, 'Upload a file');
  const type = detectFileType(buffer);
  if (!type) throw new HttpError(415, 'Only PDF, JPG and PNG files are supported');
  const name = fileNameFrom(req, type.ext);
  const sha256 = createHash('sha256').update(buffer).digest('hex');

  const duplicateOf = () =>
    scoped(db, tenantId)
      .from('documents as d')
      .join('invoices as i', 'i.document_id', 'd.id')
      .where({ 'd.company_id': companyId, 'd.sha256': sha256 })
      .first('i.id');
  const duplicate = await duplicateOf();
  if (duplicate) return res.status(409).json({ error: 'This exact file was already uploaded', invoiceId: duplicate.id });

  if (scanFile) {
    let scan;
    try {
      scan = await scanFile(buffer);
    } catch (err) {
      console.error('Malware scan failed', err.message);
      throw new HttpError(503, 'The malware scanner is unavailable. Try again in a minute.');
    }
    if (!scan.clean) {
      await audit(db, { tenantId, companyId, userId, action: 'document.malware_rejected', entityType: 'document', details: { name, sha256, signature: scan.signature }, ip });
      throw new HttpError(422, 'The file was rejected because it contains malware');
    }
  }

  const documentId = uuidv7();
  const invoiceId = uuidv7();
  const now = new Date();
  const storageKey = `${tenantId}/${companyId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${documentId}.${type.ext}`;
  await storage.put(storageKey, buffer);

  let invoice;
  try {
    invoice = await db.transaction(async (trx) => {
      const t = scoped(trx, tenantId);
      await t.insert('documents', { id: documentId, company_id: companyId, storage_key: storageKey, original_name: name, mime_type: type.mime, size_bytes: buffer.length, sha256, source: 'upload', uploaded_by: userId });
      await t.insert('invoices', { id: invoiceId, company_id: companyId, document_id: documentId, status: 'queued', created_by: userId });
      await audit(trx, { tenantId, companyId, userId, action: 'invoice.upload', entityType: 'invoice', entityId: invoiceId, details: { name, sizeBytes: buffer.length, sha256 }, ip });
      return { id: invoiceId, tenant_id: tenantId, company_id: companyId, status: 'queued' };
    });
  } catch (err) {
    await storage.remove(storageKey);
    // Two identical uploads at the same moment: the unique index lets only one through.
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This exact file was already uploaded', invoiceId: (await duplicateOf())?.id });
    throw err;
  }
  const status = await enqueue(req.app, invoice, ip);
  res.status(201).json({ invoiceId, status });
});

const listSchema = z.object({ status: z.enum(STATUSES).optional(), page: z.coerce.number().int().min(1).default(1) });
const PAGE_SIZE = 50;

invoiceRoutes.get('/', async (req, res) => {
  const { status, page } = listSchema.parse(req.query);
  const query = invoiceQuery(db, req.ctx).modify((q) => status && q.where('i.status', status));
  const [{ total }] = await query.clone().clearSelect().count({ total: '*' });
  const rows = await query.orderBy('i.created_at', 'desc').orderBy('i.id', 'desc').limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
  res.json({ invoices: rows.map(toApi), total: Number(total), page, pageSize: PAGE_SIZE });
});

const findInvoice = async (req) => {
  const row = await invoiceQuery(db, req.ctx).where('i.id', req.params.id).first();
  if (!row) throw new HttpError(404, 'Invoice not found');
  return row;
};

// Aditya: Week 3 — extraction versions (plan API: GET /invoices/:id/extractions). Each run is immutable.
const extractionToApi = (e) => ({
  id: e.id,
  version: e.version,
  engine: { text: e.text_methods.split(','), llm: e.llm_provider, model: e.model, promptVersion: e.prompt_version },
  usage: { inputTokens: e.input_tokens, outputTokens: e.output_tokens, costInr: Number(e.cost_inr), durationMs: e.duration_ms },
  ...(typeof e.output === 'string' ? JSON.parse(e.output) : e.output),
  createdAt: e.created_at,
});
const extractionsOf = (req, row) => scoped(db, req.ctx.tenantId).from('extractions').where({ invoice_id: row.id, company_id: req.ctx.companyId });

// The detail view carries the latest extraction so the page needs one request.
invoiceRoutes.get('/:id', async (req, res) => {
  const row = await findInvoice(req);
  const latest = row.extraction_id && (await extractionsOf(req, row).where('id', row.extraction_id).first());
  res.json({ ...toApi(row), extraction: latest ? extractionToApi(latest) : null });
});

invoiceRoutes.get('/:id/extractions', async (req, res) => {
  const row = await findInvoice(req);
  res.json({ extractions: (await extractionsOf(req, row).orderBy('version', 'desc')).map(extractionToApi) });
});

// The original file, exactly as uploaded. nosniff + the stored (verified) type keep browsers from reinterpreting it.
invoiceRoutes.get('/:id/document', async (req, res) => {
  const row = await findInvoice(req);
  const file = await req.app.locals.storage.get(row.storage_key);
  res.set({
    'Content-Type': row.mime_type,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.send(file);
});

invoiceRoutes.post('/:id/retry', requirePermission('invoices.upload'), async (req, res) => {
  const row = await findInvoice(req);
  const invoice = await db.transaction((trx) => setStatus(trx, row, 'queued', { userId: req.ctx.userId, ip: req.ctx.ip }));
  res.json({ status: await enqueue(req.app, invoice, req.ctx.ip) });
});
