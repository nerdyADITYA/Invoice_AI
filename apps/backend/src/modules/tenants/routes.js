// Aditya: Ampitics super-admin tenant onboarding (pilot is sales-led): create a tenant with its
// first company and company admin, list tenants, suspend/reactivate.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { hashPassword } from '../../utils/passwords.js';
import { audit } from '../audit/audit.js';
import { companyRow, companySchema, emailSchema, nameSchema, passwordSchema } from '../auth/schemas.js';
import { assertWithinLicense } from '../license/license.js';

export const tenantRoutes = Router();

const createSchema = z.object({
  name: nameSchema,
  company: companySchema,
  admin: z.object({ email: emailSchema, name: nameSchema, password: passwordSchema }),
});

tenantRoutes.get('/', async (req, res) => {
  const tenants = await db('tenants').orderBy('name').select('id', 'name', 'status', 'created_at as createdAt');
  res.json({ tenants });
});

tenantRoutes.post('/', async (req, res) => {
  const body = createSchema.parse(req.body);
  const passwordHash = await hashPassword(body.admin.password);
  const ids = { tenantId: uuidv7(), companyId: uuidv7(), adminUserId: uuidv7() };

  await db.transaction(async (trx) => {
    if (await trx('users').where('email', body.admin.email).first('id')) throw new HttpError(409, 'Email already in use');
    // Aditya: a new tenant adds one company and one user, both capped by an on-prem licence.
    await assertWithinLicense(trx, req.app.locals.license, 'companies');
    await assertWithinLicense(trx, req.app.locals.license, 'users');
    await trx('tenants').insert({ id: ids.tenantId, name: body.name });
    await trx('companies').insert({ id: ids.companyId, tenant_id: ids.tenantId, created_by: req.user.id, ...companyRow(body.company) });
    await trx('users').insert({
      id: ids.adminUserId,
      tenant_id: ids.tenantId,
      email: body.admin.email,
      name: body.admin.name,
      password_hash: passwordHash,
      created_by: req.user.id,
    });
    await trx('user_company_access').insert({
      tenant_id: ids.tenantId,
      user_id: ids.adminUserId,
      company_id: ids.companyId,
      role: 'company_admin',
      created_by: req.user.id,
    });
    await audit(trx, { tenantId: ids.tenantId, userId: req.user.id, action: 'tenant.create', entityType: 'tenant', entityId: ids.tenantId, details: { name: body.name, adminEmail: body.admin.email }, ip: req.ip });
  });
  res.status(201).json(ids);
});

tenantRoutes.patch('/:id', async (req, res) => {
  const { status } = z.object({ status: z.enum(['active', 'suspended']) }).parse(req.body);
  await db.transaction(async (trx) => {
    const updated = await trx('tenants').where('id', req.params.id).update({ status });
    if (!updated) throw new HttpError(404, 'Tenant not found');
    await audit(trx, { tenantId: req.params.id, userId: req.user.id, action: 'tenant.status_change', entityType: 'tenant', entityId: req.params.id, details: { status }, ip: req.ip });
  });
  res.status(204).end();
});
