// Aditya: company (GSTIN/branch) management inside a tenant. Runs under companyContext,
// so the caller's role comes from their access to the company in X-Company-Id.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { audit } from '../audit/audit.js';
import { companyRow, companySchema } from '../auth/schemas.js';
import { assertWithinLicense } from '../license/license.js';

export const companyRoutes = Router();

const rethrowDuplicateGstin = (err) => {
  if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'A company with this GSTIN already exists');
  throw err;
};

// Creates another company in the same tenant; the creator becomes its company admin.
companyRoutes.post('/', requirePermission('company.manage'), async (req, res) => {
  const body = companySchema.parse(req.body);
  const { tenantId, userId, ip } = req.ctx;
  const id = uuidv7();
  await db
    .transaction(async (trx) => {
      const t = scoped(trx, tenantId);
      // Aditya: on-prem licences cap the number of active companies.
      await assertWithinLicense(trx, req.app.locals.license, 'companies');
      await t.insert('companies', { id, created_by: userId, ...companyRow(body) });
      await t.insert('user_company_access', { user_id: userId, company_id: id, role: 'company_admin', created_by: userId });
      await audit(trx, { tenantId, companyId: id, userId, action: 'company.create', entityType: 'company', entityId: id, details: body, ip });
    })
    .catch(rethrowDuplicateGstin);
  res.status(201).json({ id });
});

// Only the company in X-Company-Id can be edited, so access is always checked by companyContext.
companyRoutes.patch('/:id', requirePermission('company.manage'), async (req, res) => {
  const { tenantId, companyId, userId, ip } = req.ctx;
  if (req.params.id !== companyId) throw new HttpError(403, 'Switch to this company to edit it');
  const body = companySchema.parse(req.body);
  await db
    .transaction(async (trx) => {
      await scoped(trx, tenantId).from('companies').where('id', companyId).update(companyRow(body));
      await audit(trx, { tenantId, companyId, userId, action: 'company.update', entityType: 'company', entityId: companyId, details: body, ip });
    })
    .catch(rethrowDuplicateGstin);
  res.status(204).end();
});

// Aditya: Week 5 — segregation of duties is on by default; a company admin can let people approve invoices
// they edited (for very small teams). The change is audited (plan module 1).
companyRoutes.patch('/:id/approval-settings', requirePermission('company.manage'), async (req, res) => {
  const { tenantId, companyId, userId, ip } = req.ctx;
  if (req.params.id !== companyId) throw new HttpError(403, 'Switch to this company to edit it');
  const { allowSelfApproval } = z.object({ allowSelfApproval: z.boolean() }).strict().parse(req.body ?? {});
  await db.transaction(async (trx) => {
    await scoped(trx, tenantId).from('companies').where('id', companyId).update({ allow_self_approval: allowSelfApproval });
    await audit(trx, { tenantId, companyId, userId, action: 'company.approval_settings', entityType: 'company', entityId: companyId, details: { allowSelfApproval }, ip });
  });
  res.status(204).end();
});
