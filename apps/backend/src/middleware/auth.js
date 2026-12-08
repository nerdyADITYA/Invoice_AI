// Aditya: request authentication and company context. Tenant and company are resolved
// server-side from the token's user and their access rows, never trusted from the client.
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { db } from '../database/knex.js';
import { can } from '../modules/auth/permissions.js';
import { HttpError } from './errors.js';

export async function authenticate(req, res, next) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new HttpError(401, 'Authentication required');
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw new HttpError(401, 'Invalid or expired token');
  }
  // Reload the user on every request so deactivation and tenant suspension apply immediately.
  const user = await db('users')
    .leftJoin('tenants', 'tenants.id', 'users.tenant_id')
    .where('users.id', payload.sub)
    .first('users.id', 'users.tenant_id', 'users.email', 'users.name', 'users.is_super_admin', 'users.is_active', 'tenants.status as tenant_status');
  if (!user || !user.is_active || (user.tenant_id && user.tenant_status !== 'active')) {
    throw new HttpError(401, 'Account is not active');
  }
  req.user = {
    id: user.id,
    tenantId: user.tenant_id,
    email: user.email,
    name: user.name,
    isSuperAdmin: Boolean(user.is_super_admin),
  };
  next();
}

export function requireSuperAdmin(req, res, next) {
  if (!req.user.isSuperAdmin) throw new HttpError(403, 'Permission denied');
  next();
}

export async function companyContext(req, res, next) {
  const companyId = req.get('X-Company-Id');
  if (!companyId || !req.user.tenantId) throw new HttpError(400, 'X-Company-Id header is required');
  const access = await db('user_company_access as a')
    .join('companies as c', 'c.id', 'a.company_id')
    .where({ 'a.user_id': req.user.id, 'a.company_id': companyId, 'a.tenant_id': req.user.tenantId, 'c.status': 'active' })
    .first('a.role');
  if (!access) throw new HttpError(403, 'No access to this company');
  req.ctx = { tenantId: req.user.tenantId, companyId, userId: req.user.id, role: access.role, ip: req.ip };
  next();
}

export const requirePermission = (permission) => (req, res, next) => {
  if (!can(req.ctx.role, permission)) throw new HttpError(403, 'Permission denied');
  next();
};
