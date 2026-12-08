// Aditya: vendor master for the current company (plan module 2): list/search, create, edit,
// deactivate, and spreadsheet import with a preview step. Vendors are never hard-deleted.
import express, { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { audit } from '../audit/audit.js';
import { parseVendorFile } from './import.js';
import { toApi, vendorRow, vendorSchema } from './schemas.js';

export const vendorRoutes = Router();

const rethrowDuplicate = (err) => {
  if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'A vendor with this GSTIN or code already exists');
  throw err;
};

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
const PAGE_SIZE = 50;

vendorRoutes.get('/', async (req, res) => {
  const { q, status, page } = listSchema.parse(req.query);
  // Treat % and _ typed by the user literally.
  const like = q && `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const query = scoped(db, req.ctx.tenantId)
    .from('vendors')
    .where('company_id', req.ctx.companyId)
    .modify((qb) => status && qb.where('status', status))
    .modify((qb) => like && qb.where((w) => w.whereILike('name', like).orWhereILike('code', like).orWhereILike('gstin', like)));
  const [{ total }] = await query.clone().count({ total: '*' });
  const rows = await query.orderBy('name').limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
  res.json({ vendors: rows.map(toApi), total: Number(total), page, pageSize: PAGE_SIZE });
});

vendorRoutes.get('/:id', async (req, res) => {
  const row = await scoped(db, req.ctx.tenantId).from('vendors').where({ id: req.params.id, company_id: req.ctx.companyId }).first();
  if (!row) throw new HttpError(404, 'Vendor not found');
  res.json(toApi(row));
});

vendorRoutes.post('/', requirePermission('vendors.manage'), async (req, res) => {
  const body = vendorSchema.parse(req.body);
  const { tenantId, companyId, userId, ip } = req.ctx;
  const id = uuidv7();
  await db
    .transaction(async (trx) => {
      await scoped(trx, tenantId).insert('vendors', { id, company_id: companyId, created_by: userId, ...vendorRow(body) });
      await audit(trx, { tenantId, companyId, userId, action: 'vendor.create', entityType: 'vendor', entityId: id, details: body, ip });
    })
    .catch(rethrowDuplicate);
  res.status(201).json({ id });
});

const updateSchema = vendorSchema.extend({ status: z.enum(['active', 'inactive']) });

// Full update of the vendor's details; also how a vendor is deactivated or reactivated.
vendorRoutes.patch('/:id', requirePermission('vendors.manage'), async (req, res) => {
  const body = updateSchema.parse(req.body);
  const { tenantId, companyId, userId, ip } = req.ctx;
  await db
    .transaction(async (trx) => {
      const updated = await scoped(trx, tenantId)
        .from('vendors')
        .where({ id: req.params.id, company_id: companyId })
        .update({ ...vendorRow(body), status: body.status });
      if (!updated) throw new HttpError(404, 'Vendor not found');
      await audit(trx, { tenantId, companyId, userId, action: 'vendor.update', entityType: 'vendor', entityId: req.params.id, details: body, ip });
    })
    .catch(rethrowDuplicate);
  res.status(204).end();
});

// Upload the file as the raw request body. ?commit=false previews; ?commit=true saves the valid rows.
vendorRoutes.post('/import', requirePermission('vendors.manage'), express.raw({ type: () => true, limit: '5mb' }), async (req, res) => {
  const commit = z.enum(['true', 'false']).default('false').parse(req.query.commit) === 'true';
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Upload a file');
  const { tenantId, companyId, userId, ip } = req.ctx;

  const result = await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    const existing = await t.from('vendors').where('company_id', companyId).select('gstin', 'code');
    const rows = await parseVendorFile(req.body, {
      gstins: existing.map((v) => v.gstin).filter(Boolean),
      codes: existing.map((v) => v.code).filter(Boolean),
    });
    const valid = rows.filter((r) => r.errors.length === 0);
    if (commit && valid.length) {
      await t.insert('vendors', valid.map((r) => ({ id: uuidv7(), company_id: companyId, created_by: userId, ...vendorRow(r.data) })));
      await audit(trx, { tenantId, companyId, userId, action: 'vendor.import', entityType: 'vendor', details: { imported: valid.length, skipped: rows.length - valid.length }, ip });
    }
    return { rows, valid: valid.length, invalid: rows.length - valid.length, imported: commit ? valid.length : 0 };
  });
  res.json(result);
});
