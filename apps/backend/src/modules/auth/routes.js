// Aditya: login, refresh-token rotation, logout and current-user endpoints.
// Access tokens are short-lived JWTs held in memory by the client; refresh tokens are random,
// stored hashed, sent as an httpOnly cookie, rotated on every use, and reuse revokes them all.
import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { db } from '../../database/knex.js';
import { scoped } from '../../database/scoped.js';
import { authenticate } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { uuidv7 } from '../../utils/ids.js';
import { hashPassword, verifyPassword } from '../../utils/passwords.js';
import { audit } from '../audit/audit.js';
import { emailSchema } from './schemas.js';

export const authRoutes = Router();

const COOKIE = 'refresh_token';
const COOKIE_PATH = '/api/v1/auth';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
// Compared against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

// shortcut: in-memory per-process login limiter; move to Redis once more than one backend instance runs.
const attempts = new Map();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
function limitLogin(key) {
  const now = Date.now();
  if (attempts.size > 10_000) for (const [k, a] of attempts) if (a.resetAt < now) attempts.delete(k);
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < now) return attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
  if (++entry.count > MAX_ATTEMPTS) throw new HttpError(429, 'Too many login attempts, try again later');
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: COOKIE_PATH };

async function issueTokens(trx, userId) {
  const accessToken = jwt.sign({}, config.jwtSecret, { subject: userId, expiresIn: config.accessTokenTtl, algorithm: 'HS256' });
  const refreshToken = randomBytes(32).toString('base64url');
  await trx('refresh_tokens').insert({
    id: uuidv7(),
    user_id: userId,
    token_hash: sha256(refreshToken),
    expires_at: new Date(Date.now() + config.refreshTokenDays * 86_400_000),
  });
  return { accessToken, refreshToken };
}

function sendTokens(res, { accessToken, refreshToken }) {
  res.cookie(COOKIE, refreshToken, { ...cookieOptions, maxAge: config.refreshTokenDays * 86_400_000 });
  res.json({ accessToken });
}

const activeUser = (trx, userId) =>
  trx('users')
    .leftJoin('tenants', 'tenants.id', 'users.tenant_id')
    .where('users.id', userId)
    .where('users.is_active', true)
    .where((q) => q.whereNull('users.tenant_id').orWhere('tenants.status', 'active'))
    .first('users.id', 'users.tenant_id');

authRoutes.post('/login', async (req, res) => {
  const { email, password } = z.object({ email: emailSchema, password: z.string().min(1).max(200) }).parse(req.body);
  const limitKey = `${req.ip}|${email}`;
  limitLogin(limitKey);

  const user = await db('users').where({ email }).first('id', 'tenant_id', 'password_hash');
  const passwordOk = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  const active = user && passwordOk && (await activeUser(db, user.id));
  if (!active) {
    await audit(db, { tenantId: user?.tenant_id, userId: user?.id, action: 'auth.login_failed', details: { email }, ip: req.ip });
    throw new HttpError(401, 'Invalid email or password');
  }
  attempts.delete(limitKey);
  const tokens = await db.transaction(async (trx) => {
    await audit(trx, { tenantId: user.tenant_id, userId: user.id, action: 'auth.login', ip: req.ip });
    return issueTokens(trx, user.id);
  });
  sendTokens(res, tokens);
});

authRoutes.post('/refresh', async (req, res) => {
  const token = readCookie(req, COOKIE);
  const tokens =
    token &&
    (await db.transaction(async (trx) => {
      const row = await trx('refresh_tokens').where('token_hash', sha256(token)).forUpdate().first();
      if (!row) return null;
      if (row.revoked_at) {
        // A rotated token was presented again: assume it was stolen and end every session of this user.
        await trx('refresh_tokens').where('user_id', row.user_id).whereNull('revoked_at').update({ revoked_at: trx.fn.now() });
        await audit(trx, { userId: row.user_id, action: 'auth.refresh_token_reuse', ip: req.ip });
        return null;
      }
      if (row.expires_at < new Date() || !(await activeUser(trx, row.user_id))) return null;
      await trx('refresh_tokens').where('id', row.id).update({ revoked_at: trx.fn.now() });
      return issueTokens(trx, row.user_id);
    }));
  if (!tokens) {
    res.clearCookie(COOKIE, cookieOptions);
    throw new HttpError(401, 'Session expired');
  }
  sendTokens(res, tokens);
});

authRoutes.post('/logout', async (req, res) => {
  const token = readCookie(req, COOKIE);
  if (token) {
    const row = await db('refresh_tokens').where('token_hash', sha256(token)).first('id', 'user_id');
    if (row) {
      await db.transaction(async (trx) => {
        await trx('refresh_tokens').where('id', row.id).whereNull('revoked_at').update({ revoked_at: trx.fn.now() });
        await audit(trx, { userId: row.user_id, action: 'auth.logout', ip: req.ip });
      });
    }
  }
  res.clearCookie(COOKIE, cookieOptions);
  res.status(204).end();
});

authRoutes.get('/me', authenticate, async (req, res) => {
  const companies = req.user.tenantId
    ? await scoped(db, req.user.tenantId)
        .from('user_company_access as a')
        .join('companies as c', 'c.id', 'a.company_id')
        .where({ 'a.user_id': req.user.id, 'c.status': 'active' })
        .orderBy('c.name')
        // Aditya: Week 5 — approval limit and the self-approval setting, so the UI can explain approval rules.
        .select('c.id', 'c.name', 'c.gstin', 'a.role', 'a.approval_limit as approvalLimit', 'c.allow_self_approval as allowSelfApproval')
    : [];
  res.json({ user: req.user, companies: companies.map((c) => ({ ...c, approvalLimit: c.approvalLimit === null ? null : Number(c.approvalLimit), allowSelfApproval: Boolean(c.allowSelfApproval) })) });
});
