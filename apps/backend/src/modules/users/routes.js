// Aditya: user management for company admins — list, add and change role/active status of
// users in the current company. Email invitations come with the email module (Week 6).
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { hashPassword } from '../../utils/passwords.js';
import { audit } from '../audit/audit.js';
import { ROLES } from '../auth/permissions.js';
import { assertWithinLicense } from '../license/license.js';
import { emailSchema, nameSchema, passwordSchema } from '../auth/schemas.js';

export const userRoutes = Router();
userRoutes.use(requirePermission('users.manage'));

userRoutes.get('/', async (req, res) => {
  const users = await scoped(db, req.ctx.tenantId)
    .from('user_company_access as a')
    .join('users as u', 'u.id', 'a.user_id')
    .where('a.company_id', req.ctx.companyId)
    .orderBy('u.name')
    .select('u.id', 'u.email', 'u.name', 'u.is_active as isActive', 'a.role', 'a.approval_limit as approvalLimit');
  // Aditya: Week 5 — approval limit per user (null = no limit).
  res.json({ users: users.map((u) => ({ ...u, isActive: Boolean(u.isActive), approvalLimit: u.approvalLimit === null ? null : Number(u.approvalLimit) })) });
});

const createSchema = z.object({ email: emailSchema, name: nameSchema, password: passwordSchema, role: z.enum(ROLES) });

// Adds a new user, or gives an existing user of this tenant access to the current company.
userRoutes.post('/', async (req, res) => {
  const body = createSchema.parse(req.body);
  const { tenantId, companyId, userId, ip } = req.ctx;
  const passwordHash = await hashPassword(body.password);
  const id = await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    // Emails are unique across all tenants, so this lookup is deliberately unscoped.
    const existing = await trx('users').where('email', body.email).first('id', 'tenant_id');
    if (existing && existing.tenant_id !== tenantId) throw new HttpError(409, 'Email already in use');
    if (existing && (await t.from('user_company_access').where({ user_id: existing.id, company_id: companyId }).first('user_id'))) {
      throw new HttpError(409, 'User already has access to this company');
    }
    const id = existing?.id ?? uuidv7();
    // Aditya: on-prem licences cap active users; only a brand-new user adds to the count.
    if (!existing) await assertWithinLicense(trx, req.app.locals.license, 'users');
    if (!existing) await t.insert('users', { id, email: body.email, name: body.name, password_hash: passwordHash, created_by: userId });
    await t.insert('user_company_access', { user_id: id, company_id: companyId, role: body.role, created_by: userId });
    await audit(trx, { tenantId, companyId, userId, action: 'user.grant_access', entityType: 'user', entityId: id, details: { email: body.email, role: body.role, newUser: !existing }, ip });
    return id;
  });
  res.status(201).json({ id });
});

// Aditya: Week 5 — approvalLimit in rupees; null removes the limit.
const updateSchema = z.object({ role: z.enum(ROLES).optional(), isActive: z.boolean().optional(), approvalLimit: z.number().nonnegative().max(1e15).nullable().optional() }).strict();

userRoutes.patch('/:id', async (req, res) => {
  const body = updateSchema.parse(req.body);
  const { tenantId, companyId, userId, ip } = req.ctx;
  // Prevents an admin locking themselves (and possibly the company) out.
  if (req.params.id === userId) throw new HttpError(400, 'You cannot change your own role or status');
  await db.transaction(async (trx) => {
    const t = scoped(trx, tenantId);
    const access = await t.from('user_company_access').where({ user_id: req.params.id, company_id: companyId }).first('role');
    if (!access) throw new HttpError(404, 'User not found');
    if (body.role) await t.from('user_company_access').where({ user_id: req.params.id, company_id: companyId }).update({ role: body.role });
    if (body.approvalLimit !== undefined) await t.from('user_company_access').where({ user_id: req.params.id, company_id: companyId }).update({ approval_limit: body.approvalLimit });
    if (body.isActive !== undefined) {
      // Aditya: reactivating counts against the on-prem licence (the user itself is excluded so re-saving an active user is fine).
      if (body.isActive) await assertWithinLicense(trx, req.app.locals.license, 'users', req.params.id);
      await t.from('users').where('id', req.params.id).update({ is_active: body.isActive });
      if (!body.isActive) await trx('refresh_tokens').where('user_id', req.params.id).whereNull('revoked_at').update({ revoked_at: trx.fn.now() });
    }
    await audit(trx, { tenantId, companyId, userId, action: 'user.update', entityType: 'user', entityId: req.params.id, details: body, ip });
  });
  res.status(204).end();
});
