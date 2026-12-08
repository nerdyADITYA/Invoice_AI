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
import { can } from '../auth/permissions.js';
import { detectFileType } from '../documents/fileType.js';
import { loadInvoice, runValidation } from '../validations/run.js';
import { matchVendor } from '../vendors/match.js';
import { fromDb, HEADER_FIELDS, headerPatchSchema, ITEM_FIELDS, itemSchema } from './fields.js';
import { setStatus } from './status.js';
import { keyParts, replaceItems } from './workingCopy.js';

export const invoiceRoutes = Router();

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const STATUSES = ['queued', 'processing', 'needs_review', 'processing_failed', 'pending_approval', 'approved'];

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
  // Aditya: Week 5 — approval and export state for the list and review screen.
  revision: r.revision,
  submitted: r.submitted_by ? { by: r.submitted_by_name, at: r.submitted_at } : null,
  approved: r.approved_by ? { by: r.approved_by_name, at: r.approved_at } : null,
  rejectionReason: r.rejection_reason,
  exported: r.export_batch_id ? { batchId: r.export_batch_id, at: r.exported_at } : null,
});

const invoiceQuery = (trx, ctx) =>
  scoped(trx, ctx.tenantId)
    .from('invoices as i')
    .join('documents as d', 'd.id', 'i.document_id')
    .leftJoin('vendors as v', 'v.id', 'i.vendor_id')
    .leftJoin('users as us', 'us.id', 'i.submitted_by')
    .leftJoin('users as ua', 'ua.id', 'i.approved_by')
    .where('i.company_id', ctx.companyId)
    .select('i.*', 'd.original_name', 'd.mime_type', 'd.size_bytes', 'd.storage_key', 'v.name as vendor_name', 'us.name as submitted_by_name', 'ua.name as approved_by_name');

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

// Aditya: Week 6 dashboard figures for the active company — invoices per status (exported counted apart from
// approved), this month's uploads and their value, the typical reading time, top vendors by value, and the
// invoices waiting on someone. Registered before /:id so "summary" is not read as an invoice id.
invoiceRoutes.get('/summary', async (req, res) => {
  const t = scoped(db, req.ctx.tenantId);
  const mine = () => t.from('invoices').where('company_id', req.ctx.companyId);
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of await mine().select('status', db.raw('export_batch_id is not null as exported')).count({ n: '*' }).groupBy('status', 'exported')) {
    if (r.exported) byStatus.exported = (byStatus.exported ?? 0) + Number(r.n);
    else if (r.status in byStatus) byStatus[r.status] += Number(r.n);
  }
  byStatus.exported ??= 0;
  // The month starts at midnight India time (UTC+5:30).
  const IST = 330 * 60 * 1000;
  const now = new Date(Date.now() + IST);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - IST);
  const [month] = await mine().where('created_at', '>=', monthStart).count({ n: '*' }).sum({ value: 'grand_total' });
  const topVendors = await t
    .from('invoices as i')
    .leftJoin('vendors as v', 'v.id', 'i.vendor_id')
    .where('i.company_id', req.ctx.companyId)
    .whereNotNull('i.grand_total')
    .whereRaw('coalesce(v.name, i.supplier_name) is not null')
    .select(db.raw('coalesce(v.name, i.supplier_name) as name'))
    .count({ invoices: '*' })
    .sum({ value: 'i.grand_total' })
    .groupByRaw('coalesce(v.name, i.supplier_name)')
    .orderBy('value', 'desc')
    .limit(5);
  const waiting = await invoiceQuery(db, req.ctx).whereIn('i.status', ['needs_review', 'pending_approval']).orderBy('i.updated_at', 'desc').limit(6);
  res.json({
    byStatus,
    thisMonth: { invoices: Number(month.n), value: Number(month.value ?? 0) },
    typicalProcessingMs: await typicalProcessingMs(req),
    topVendors: topVendors.map((v) => ({ name: v.name, invoices: Number(v.invoices), value: Number(v.value) })),
    waiting: waiting.map(toApi),
  });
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

// Aditya: Week 4 — the detail view carries the editable working copy, latest validation, vendor
// suggestions and latest extraction (for confidence and highlight boxes), so the review screen needs one request.
async function detail(req) {
  const row = await findInvoice(req);
  const t = scoped(db, req.ctx.tenantId);
  const latest = row.extraction_id && (await extractionsOf(req, row).where('id', row.extraction_id).first());
  const items = await t.from('invoice_items').where('invoice_id', row.id).orderBy('position');
  let vendorSuggestions = [];
  if (!row.vendor_id && (row.supplier_name || row.supplier_gstin)) {
    // shortcut: compares against all of the company's vendors in memory; fine for a few thousand vendors.
    const vendors = await t.from('vendors').where('company_id', req.ctx.companyId).select('id', 'name', 'gstin', 'status');
    const match = matchVendor(vendors, { gstin: row.supplier_gstin, name: row.supplier_name });
    vendorSuggestions = (match.vendor ? [match.vendor] : match.suggestions).map(({ id, name, gstin }) => ({ id, name, gstin }));
  }
  return {
    ...toApi(row),
    rowVersion: row.row_version,
    values: fromDb(HEADER_FIELDS, row),
    lineItems: items.map((it) => ({ id: it.id, ...fromDb(ITEM_FIELDS, it) })),
    validation: typeof row.validation === 'string' ? JSON.parse(row.validation) : row.validation,
    validatedAt: row.validated_at,
    vendorSuggestions,
    extraction: latest ? extractionToApi(latest) : null,
    // Aditya: the model call reports no progress, so the waiting screen estimates it from how long this
    // company's recent extractions took (null until there is a first one).
    typicalProcessingMs: ['queued', 'processing'].includes(row.status) ? await typicalProcessingMs(req) : undefined,
  };
}

// shortcut: plain average of the last 10 runs; switch to a median if one slow outlier skews the estimate.
async function typicalProcessingMs(req) {
  const recent = await scoped(db, req.ctx.tenantId).from('extractions').where('company_id', req.ctx.companyId).orderBy('created_at', 'desc').limit(10).pluck('duration_ms');
  return recent.length ? Math.round(recent.reduce((a, b) => a + b, 0) / recent.length) : null;
}

invoiceRoutes.get('/:id', async (req, res) => res.json(await detail(req)));

const patchSchema = z
  .object({
    rowVersion: z.number().int().min(0),
    fields: headerPatchSchema.optional(),
    // When sent, the complete list of line items in order; items without an id are new, missing ones are removed.
    lineItems: z.array(itemSchema).max(500).optional(),
    vendorId: z.string().max(36).nullable().optional(),
  })
  .strict();

const shown = (v) => (v === null || v === undefined ? null : String(v));
const lineField = (i, f) => `line ${i + 1} · ${f}`;

// Edit fields, line items and vendor (Needs review only). Every changed value is recorded (who, old → new),
// then validation re-runs. rowVersion stops two people silently overwriting each other.
invoiceRoutes.patch('/:id', requirePermission('invoices.edit'), async (req, res) => {
  const body = patchSchema.parse(req.body);
  const { tenantId, companyId, userId, ip } = req.ctx;
  const { id } = await findInvoice(req);
  await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    const { row, inv, items } = await loadInvoice(trx, tenantId, id);
    if (row.status !== 'needs_review') throw new HttpError(409, 'Only invoices in Needs review can be edited');
    if (row.row_version !== body.rowVersion) throw new HttpError(409, 'The invoice was changed by someone else. Reload and try again.');

    const changes = [];
    const header = {};
    for (const [key, value] of Object.entries(body.fields ?? {})) {
      if (shown(inv[key]) === shown(value)) continue;
      header[key] = value;
      changes.push({ field: key, old: inv[key], new: value });
    }

    let vendorId = row.vendor_id;
    if (body.vendorId !== undefined && body.vendorId !== row.vendor_id) {
      const vendorName = async (vid) => vid && (await t.from('vendors').where({ id: vid, company_id: companyId }).first('name'))?.name;
      const name = await vendorName(body.vendorId);
      if (body.vendorId && !name) throw new HttpError(400, 'Vendor not found');
      changes.push({ field: 'vendor', old: await vendorName(row.vendor_id), new: name ?? null });
      vendorId = body.vendorId;
    }

    if (body.lineItems) {
      const existing = new Map(items.map((it, i) => [it.id, { values: fromDb(ITEM_FIELDS, it), position: i + 1 }]));
      const next = body.lineItems.map((item, i) => {
        if (item.id && !existing.has(item.id)) throw new HttpError(400, `Line ${i + 1} does not belong to this invoice`);
        const prev = item.id ? existing.get(item.id).values : null;
        const values = Object.fromEntries(Object.keys(ITEM_FIELDS).map((k) => [k, k in item ? item[k] : (prev?.[k] ?? null)]));
        if (!prev) changes.push({ field: `line ${i + 1}`, old: null, new: `added: ${values.description ?? '(no description)'}` });
        else for (const k of Object.keys(ITEM_FIELDS)) if (shown(prev[k]) !== shown(values[k])) changes.push({ field: lineField(i, k), old: prev[k], new: values[k] });
        return { id: item.id ?? uuidv7(), ...values };
      });
      const kept = new Set(next.map((it) => it.id));
      for (const [itemId, { values, position }] of existing) {
        if (!kept.has(itemId)) changes.push({ field: `line ${position}`, old: `removed: ${values.description ?? '(no description)'}`, new: null });
      }
      await replaceItems(trx, tenantId, companyId, id, next);
    }

    const updated = await t
      .from('invoices')
      .where({ id, row_version: body.rowVersion })
      .update({ ...header, ...keyParts({ ...inv, ...header }), vendor_id: vendorId, row_version: body.rowVersion + 1, updated_by: userId });
    if (!updated) throw new HttpError(409, 'The invoice was changed by someone else. Reload and try again.');
    if (changes.length) {
      await t.insert('invoice_field_changes', changes.map((c) => ({ id: uuidv7(), company_id: companyId, invoice_id: id, field: c.field, old_value: shown(c.old), new_value: shown(c.new), changed_by: userId })));
    }
    const validation = await runValidation(trx, tenantId, id);
    await audit(trx, { tenantId, companyId, userId, action: 'invoice.edit', entityType: 'invoice', entityId: id, details: { changed: changes.map((c) => c.field).slice(0, 100), failed: validation.failed, warnings: validation.warnings }, ip });
  });
  res.json(await detail(req));
});

// Re-run validation without editing (e.g. after a vendor or company GSTIN was fixed elsewhere).
invoiceRoutes.post('/:id/validate', requirePermission('invoices.edit'), async (req, res) => {
  const { id, status } = await findInvoice(req);
  if (status !== 'needs_review') throw new HttpError(409, 'Only invoices in Needs review can be re-validated');
  await db.transaction((trx) => runValidation(trx, req.ctx.tenantId, id));
  res.json(await detail(req));
});

// Aditya: Week 5 — approval workflow (plan module 7). The client asks for actions, never statuses; every
// action is a guarded status change with an audit record (reasons included), which is the approval history.
// shortcut: single-step approval within the approver's limit; add amount-band chains (approval_rules/steps) if a pilot needs two approvers.
const reasonSchema = z.object({ reason: z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500) }).strict();
const submitSchema = z.object({ overrideReason: z.string().trim().min(3, 'Give an override reason (at least 3 characters)').max(500).optional() }).strict();
const inr = (n) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
const bump = (row) => ({ row_version: row.row_version + 1 }); // open review tabs must reload after a workflow action

invoiceRoutes.post('/:id/submit', requirePermission('invoices.edit'), async (req, res) => {
  const body = submitSchema.parse(req.body ?? {});
  const { tenantId, userId, ip, role } = req.ctx;
  const row = await findInvoice(req);
  if (row.status !== 'needs_review') throw new HttpError(409, 'Only invoices in Needs review can be submitted for approval');
  await db.transaction(async (trx) => {
    // Checked again here, so a stale screen cannot submit an invoice whose checks now fail.
    const { failed } = await runValidation(trx, tenantId, row.id);
    if (failed && !body.overrideReason) throw new HttpError(409, `${failed} check(s) failed. Fix them before submitting, or a Company Admin can submit with an override reason.`);
    if (failed && !can(role, 'invoices.override')) throw new HttpError(403, 'Only a Company Admin can submit an invoice with failed checks');
    await setStatus(trx, row, 'pending_approval', {
      userId,
      ip,
      set: { submitted_by: userId, submitted_at: new Date(), rejection_reason: null, ...bump(row) },
      details: { revision: row.revision, ...(failed && { failedChecks: failed, overrideReason: body.overrideReason }) },
    });
  });
  res.json(await detail(req));
});

invoiceRoutes.post('/:id/approve', requirePermission('invoices.approve'), async (req, res) => {
  const { tenantId, companyId, userId, ip } = req.ctx;
  const row = await findInvoice(req);
  if (row.status !== 'pending_approval') throw new HttpError(409, 'Only invoices pending approval can be approved');
  await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    const { approval_limit: limit } = await t.from('user_company_access').where({ user_id: userId, company_id: companyId }).first('approval_limit');
    const total = Number(row.grand_total ?? 0);
    if (limit !== null && total > Number(limit)) throw new HttpError(403, `The grand total ${inr(total)} is above your approval limit of ${inr(Number(limit))}`);
    // Segregation of duties (plan module 1): whoever edited this revision's data cannot approve it.
    const { allow_self_approval: selfApproval } = await t.from('companies').where('id', companyId).first('allow_self_approval');
    if (!selfApproval) {
      const since = (await t.from('invoice_revisions').where('invoice_id', row.id).max({ at: 'created_at' }).first())?.at;
      const edited = await t.from('invoice_field_changes').where({ invoice_id: row.id, changed_by: userId }).modify((q) => since && q.where('created_at', '>=', since)).first('id');
      if (edited) throw new HttpError(403, 'You edited this invoice, so another approver must approve it (segregation of duties)');
    }
    await setStatus(trx, row, 'approved', { userId, ip, set: { approved_by: userId, approved_at: new Date(), ...bump(row) }, details: { revision: row.revision, grandTotal: total } });
  });
  res.json(await detail(req));
});

invoiceRoutes.post('/:id/reject', requirePermission('invoices.approve'), async (req, res) => {
  const { reason } = reasonSchema.parse(req.body ?? {});
  const row = await findInvoice(req);
  if (row.status !== 'pending_approval') throw new HttpError(409, 'Only invoices pending approval can be rejected');
  await db.transaction((trx) =>
    setStatus(trx, row, 'needs_review', {
      userId: req.ctx.userId,
      ip: req.ctx.ip,
      set: { rejection_reason: reason, submitted_by: null, submitted_at: null, ...bump(row) },
      details: { revision: row.revision, reason },
    }),
  );
  res.json(await detail(req));
});

// Revision of an approved invoice (plan module 6): the approved values are kept as a snapshot, the revision
// number goes up and the invoice goes through review and approval again.
invoiceRoutes.post('/:id/revise', requirePermission('invoices.edit'), async (req, res) => {
  const { reason } = reasonSchema.parse(req.body ?? {});
  const { tenantId, companyId, userId, ip } = req.ctx;
  const row = await findInvoice(req);
  if (row.status !== 'approved') throw new HttpError(409, 'Only approved invoices can be revised');
  // shortcut: exported invoices cannot be revised yet; add a reversal row in the next export (plan Phase 2) when pilots need it.
  if (row.export_batch_id) throw new HttpError(409, 'This invoice was already exported, so it cannot be revised here yet. Correct it in your accounting software.');
  await db.transaction(async (trx) => {
    const { inv, items } = await loadInvoice(trx, tenantId, row.id);
    const snapshot = { values: fromDb(HEADER_FIELDS, inv), vendorId: row.vendor_id, lineItems: items.map((it) => fromDb(ITEM_FIELDS, it)), approved: { by: row.approved_by, at: row.approved_at } };
    await scoped(trx, tenantId).insert('invoice_revisions', { id: uuidv7(), company_id: companyId, invoice_id: row.id, revision: row.revision, snapshot: JSON.stringify(snapshot), reason, created_by: userId });
    await setStatus(trx, row, 'needs_review', {
      userId,
      ip,
      set: { revision: row.revision + 1, approved_by: null, approved_at: null, submitted_by: null, submitted_at: null, rejection_reason: null, ...bump(row) },
      details: { revision: row.revision + 1, reason },
    });
  });
  res.json(await detail(req));
});

// Field-level changes plus workflow actions, newest first.
invoiceRoutes.get('/:id/history', async (req, res) => {
  const row = await findInvoice(req);
  const t = scoped(db, req.ctx.tenantId);
  const changes = await t
    .from('invoice_field_changes as c')
    .leftJoin('users as u', 'u.id', 'c.changed_by')
    .where('c.invoice_id', row.id)
    .orderBy('c.created_at', 'desc')
    .limit(500)
    .select('c.field', 'c.old_value', 'c.new_value', 'c.created_at', 'u.name as user_name');
  const actions = await t
    .from('audit_logs as a')
    .leftJoin('users as u', 'u.id', 'a.user_id')
    .where({ 'a.entity_type': 'invoice', 'a.entity_id': row.id })
    .orderBy('a.created_at', 'desc')
    .limit(200)
    .select('a.action', 'a.details', 'a.created_at', 'u.name as user_name');
  res.json({
    changes: changes.map((c) => ({ field: c.field, oldValue: c.old_value, newValue: c.new_value, by: c.user_name, at: c.created_at })),
    actions: actions.map((a) => ({ action: a.action, details: typeof a.details === 'string' ? JSON.parse(a.details) : a.details, by: a.user_name ?? 'System', at: a.created_at })),
  });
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
  // Aditya: Week 4 — needs_review → queued is now a valid transition (re-extract), so retry checks its own case.
  if (row.status !== 'processing_failed') throw new HttpError(409, 'Only failed invoices can be retried');
  const invoice = await db.transaction((trx) => setStatus(trx, row, 'queued', { userId: req.ctx.userId, ip: req.ctx.ip }));
  res.json({ status: await enqueue(req.app, invoice, req.ctx.ip) });
});

// Aditya: Week 4 — re-extract a reviewed invoice (plan API: POST /invoices/:id/reprocess). The new extraction
// replaces the working copy; edits are kept in the field history and the earlier extraction stays stored.
invoiceRoutes.post('/:id/reprocess', requirePermission('invoices.edit'), async (req, res) => {
  const row = await findInvoice(req);
  if (row.status !== 'needs_review') throw new HttpError(409, 'Only invoices in Needs review can be re-extracted');
  const invoice = await db.transaction((trx) => setStatus(trx, row, 'queued', { userId: req.ctx.userId, ip: req.ctx.ip }));
  res.json({ status: await enqueue(req.app, invoice, req.ctx.ip) });
});
