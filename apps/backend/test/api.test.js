// Aditya: Week 1 integration tests — login, refresh-token rotation and reuse detection,
// role permissions, and cross-tenant isolation (plan section 3: tested from Week 1).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { uuidv7 } from '../src/utils/ids.js';
import { hashPassword } from '../src/utils/passwords.js';
import { db, startApp } from './helpers.js';

const PASSWORD = 'correct-horse-battery';
let app;
let superToken;
const A = {};
const B = {};

const login = async (email, password = PASSWORD) => app.call('POST', '/auth/login', { body: { email, password } });

async function createTenant(name, email, gstin) {
  const res = await app.call('POST', '/tenants', {
    token: superToken,
    body: { name, company: { name: `${name} Pvt Ltd`, gstin }, admin: { email, name: `${name} Admin`, password: PASSWORD } },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { body } = await login(email);
  return { ...res.body, token: body.accessToken };
}

before(async () => {
  app = await startApp();
  await db('users').insert({ id: uuidv7(), email: 'root@ampitics.test', name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true });
  superToken = (await login('root@ampitics.test')).body.accessToken;
  Object.assign(A, await createTenant('Alpha', 'admin@alpha.test', '27AAPFU0939F1ZV'));
  Object.assign(B, await createTenant('Beta', 'admin@beta.test'));
});

after(() => app.close());

test('health check reaches the database', async () => {
  assert.equal((await app.call('GET', '/health')).status, 200);
});

test('wrong password is rejected and audited', async () => {
  assert.equal((await login('admin@alpha.test', 'wrong-password')).status, 401);
  assert.ok(await db('audit_logs').where({ action: 'auth.login_failed', tenant_id: A.tenantId }).first());
});

test('/auth/me lists only the user’s own companies', async () => {
  const res = await app.call('GET', '/auth/me', { token: A.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.companies.map((c) => c.id), [A.companyId]);
  assert.equal(res.body.companies[0].role, 'company_admin');
});

test('cross-tenant: another tenant’s company id in X-Company-Id is refused', async () => {
  const res = await app.call('GET', '/users', { token: A.token, company: B.companyId });
  assert.equal(res.status, 403);
});

test('cross-tenant: cannot modify or claim users of another tenant', async () => {
  const patch = await app.call('PATCH', `/users/${B.adminUserId}`, { token: A.token, company: A.companyId, body: { isActive: false } });
  assert.equal(patch.status, 404);
  const create = await app.call('POST', '/users', {
    token: A.token,
    company: A.companyId,
    body: { email: 'admin@beta.test', name: 'X', password: PASSWORD, role: 'viewer' },
  });
  assert.equal(create.status, 409);
  const list = await app.call('GET', '/users', { token: A.token, company: A.companyId });
  assert.deepEqual(list.body.users.map((u) => u.email), ['admin@alpha.test']);
});

test('super admin has no tenant data access; tenant users cannot reach tenant admin', async () => {
  assert.equal((await app.call('GET', '/users', { token: superToken, company: A.companyId })).status, 400);
  assert.equal((await app.call('GET', '/tenants', { token: A.token })).status, 403);
});

test('viewer cannot manage users; deactivation takes effect immediately', async () => {
  const created = await app.call('POST', '/users', {
    token: A.token,
    company: A.companyId,
    body: { email: 'viewer@alpha.test', name: 'Viewer', password: PASSWORD, role: 'viewer' },
  });
  assert.equal(created.status, 201);
  const viewerToken = (await login('viewer@alpha.test')).body.accessToken;
  assert.equal((await app.call('GET', '/users', { token: viewerToken, company: A.companyId })).status, 403);

  const off = await app.call('PATCH', `/users/${created.body.id}`, { token: A.token, company: A.companyId, body: { isActive: false } });
  assert.equal(off.status, 204);
  assert.equal((await app.call('GET', '/auth/me', { token: viewerToken })).status, 401);
  assert.equal((await login('viewer@alpha.test')).status, 401);
});

test('admin cannot change their own role', async () => {
  const res = await app.call('PATCH', `/users/${A.adminUserId}`, { token: A.token, company: A.companyId, body: { role: 'viewer' } });
  assert.equal(res.status, 400);
});

test('refresh tokens rotate and a reused token revokes every session', async () => {
  const first = await login('admin@beta.test');
  const second = await app.call('POST', '/auth/refresh', { cookie: first.cookie });
  assert.equal(second.status, 200);
  assert.notEqual(second.cookie, first.cookie);

  assert.equal((await app.call('POST', '/auth/refresh', { cookie: first.cookie })).status, 401);
  assert.equal((await app.call('POST', '/auth/refresh', { cookie: second.cookie })).status, 401);
});

test('company GSTIN is validated and unique within a tenant', async () => {
  const bad = await app.call('POST', '/companies', { token: A.token, company: A.companyId, body: { name: 'Plant 2', gstin: '27AAPFU0939F1ZW' } });
  assert.equal(bad.status, 400);
  const dup = await app.call('POST', '/companies', { token: A.token, company: A.companyId, body: { name: 'Plant 2', gstin: '27AAPFU0939F1ZV' } });
  assert.equal(dup.status, 409);
  const ok = await app.call('POST', '/companies', { token: A.token, company: A.companyId, body: { name: 'Plant 2' } });
  assert.equal(ok.status, 201);
  const me = await app.call('GET', '/auth/me', { token: A.token });
  assert.equal(me.body.companies.length, 2);
});

test('suspending a tenant blocks its users', async () => {
  assert.equal((await app.call('PATCH', `/tenants/${B.tenantId}`, { token: superToken, body: { status: 'suspended' } })).status, 204);
  assert.equal((await app.call('GET', '/auth/me', { token: B.token })).status, 401);
  assert.equal((await login('admin@beta.test')).status, 401);
});
