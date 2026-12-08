// Aditya: Week 5 — export batches (plan module 8A, API: POST /exports, GET /exports/:id). An export takes the
// approved invoices not exported yet (optionally by invoice date), stamps them with a new batch and records it.
// The batch file can be downloaded again at any time and always contains the same invoices (an exported
// invoice cannot be revised, so its values do not change). The flow is format-neutral so Tally can be added
// as a second format later (deferred, see plan Week 5).
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { audit } from '../audit/audit.js';
import { fromDb, HEADER_FIELDS, ITEM_FIELDS } from '../invoices/fields.js';
import { todayInIndia } from '../validations/run.js';
import { invoicesWorkbook } from './excel.js';

export const exportRoutes = Router();
exportRoutes.use(requirePermission('invoices.export'));

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const createSchema = z
  .object({ from: isoDate.optional(), to: isoDate.optional() })
  .strict()
  .refine((b) => !b.from || !b.to || b.from <= b.to, { message: '"From" must be on or before "To"' });

const toApi = (b) => ({ id: b.id, format: b.format, filters: typeof b.filters === 'string' ? JSON.parse(b.filters) : b.filters, invoiceCount: b.invoice_count, by: b.user_name, at: b.created_at });

exportRoutes.get('/', async (req, res) => {
  const batches = await scoped(db, req.ctx.tenantId)
    .from('export_batches as b')
    .leftJoin('users as u', 'u.id', 'b.created_by')
    .where('b.company_id', req.ctx.companyId)
    .orderBy('b.created_at', 'desc')
    .limit(100)
    .select('b.*', 'u.name as user_name');
  // Approved invoices waiting for export, so the page can say what the next export will contain.
  const [{ pending }] = await scoped(db, req.ctx.tenantId).from('invoices').where({ company_id: req.ctx.companyId, status: 'approved' }).whereNull('export_batch_id').count({ pending: '*' });
  res.json({ batches: batches.map(toApi), pendingInvoices: Number(pending) });
});

exportRoutes.post('/', async (req, res) => {
  const body = createSchema.parse(req.body ?? {});
  const { tenantId, companyId, userId, ip } = req.ctx;
  const id = uuidv7();
  const count = await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    // Only rows still unexported are stamped, so two exports at the same moment never share an invoice.
    const count = await t
      .from('invoices')
      .where({ company_id: companyId, status: 'approved' })
      .whereNull('export_batch_id')
      .modify((q) => body.from && q.where('invoice_date', '>=', body.from))
      .modify((q) => body.to && q.where('invoice_date', '<=', body.to))
      .update({ export_batch_id: id, exported_at: new Date() });
    if (!count) throw new HttpError(400, 'No approved invoices waiting for export match these dates');
    await t.insert('export_batches', { id, company_id: companyId, format: 'xlsx', filters: JSON.stringify(body), invoice_count: count, created_by: userId });
    await audit(trx, { tenantId, companyId, userId, action: 'export.create', entityType: 'export_batch', entityId: id, details: { format: 'xlsx', invoiceCount: count, ...body }, ip });
    return count;
  });
  res.status(201).json({ id, invoiceCount: count });
});

exportRoutes.get('/:id/file', async (req, res) => {
  const t = scoped(db, req.ctx.tenantId);
  const batch = await t.from('export_batches').where({ id: req.params.id, company_id: req.ctx.companyId }).first();
  if (!batch) throw new HttpError(404, 'Export not found');
  const rows = await t
    .from('invoices as i')
    .leftJoin('vendors as v', 'v.id', 'i.vendor_id')
    .leftJoin('users as ua', 'ua.id', 'i.approved_by')
    .where({ 'i.company_id': req.ctx.companyId, 'i.export_batch_id': batch.id })
    .orderBy('i.invoice_date')
    .orderBy('i.id')
    .select('i.*', 'v.name as vendor_name', 'v.code as vendor_code', 'v.purchase_ledger', 'ua.name as approved_by_name');
  const items = rows.length ? await t.from('invoice_items').whereIn('invoice_id', rows.map((r) => r.id)).orderBy('invoice_id').orderBy('position') : [];
  const itemsByInvoice = Map.groupBy(items, (it) => it.invoice_id);
  for (const [key, list] of itemsByInvoice) itemsByInvoice.set(key, list.map((it) => fromDb(ITEM_FIELDS, it)));
  const invoices = rows.map((r) => ({
    ...fromDb(HEADER_FIELDS, r),
    id: r.id,
    revision: r.revision,
    vendor_name: r.vendor_name,
    vendor_code: r.vendor_code,
    purchase_ledger: r.purchase_ledger,
    approved_by_name: r.approved_by_name,
    approved_at: r.approved_at && todayInIndia(r.approved_at), // the approval day in India, not UTC
  }));
  const file = await invoicesWorkbook(invoices, itemsByInvoice);
  await audit(db, { tenantId: req.ctx.tenantId, companyId: req.ctx.companyId, userId: req.ctx.userId, action: 'export.download', entityType: 'export_batch', entityId: batch.id, ip: req.ctx.ip });
  const stamp = new Date(batch.created_at).toISOString().slice(0, 10);
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="invoices-${stamp}-${batch.id.slice(-6)}.xlsx"`,
    'Cache-Control': 'private, no-store',
  });
  res.send(file);
});
