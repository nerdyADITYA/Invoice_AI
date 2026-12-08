// Aditya: licence tests — signature checks, user/company caps, and expiry blocking the API.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { signLicense, verifyLicense } from '../src/modules/license/license.js';
import { uuidv7 } from '../src/utils/ids.js';
import { hashPassword } from '../src/utils/passwords.js';
import { db, startApp } from './helpers.js';

const pem = (k, type) => k.export({ type, format: 'pem' });
const keys = generateKeyPairSync('ed25519');
const privateKey = pem(keys.privateKey, 'pkcs8');
const publicKey = pem(keys.publicKey, 'spki');
const payload = {
  licenseId: 'lic-1',
  customer: 'Acme',
  issuedAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2099-12-31T18:29:59.000Z',
  maxUsers: 2,
  maxCompanies: 1,
};

test('a correctly signed licence verifies', () => {
  assert.deepEqual(verifyLicense(signLicense(payload, privateKey), publicKey), payload);
});

test('a tampered licence or another key is rejected', () => {
  const signed = JSON.parse(signLicense(payload, privateKey));
  const forged = Buffer.from(JSON.stringify({ ...payload, maxUsers: 999 })).toString('base64url');
  assert.throws(() => verifyLicense(JSON.stringify({ ...signed, payload: forged }), publicKey), /signature is invalid/);
  const other = pem(generateKeyPairSync('ed25519').publicKey, 'spki');
  assert.throws(() => verifyLicense(JSON.stringify(signed), other), /signature is invalid/);
});

const PASSWORD = 'correct-horse-battery';
let server;
let superToken;

before(async () => {
  server = await startApp({ license: verifyLicense(signLicense(payload, privateKey), publicKey) });
  await db('users').insert({ id: uuidv7(), email: 'root@ampitics.test', name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true });
  superToken = (await server.call('POST', '/auth/login', { body: { email: 'root@ampitics.test', password: PASSWORD } })).body.accessToken;
});

after(() => server.close());

test('licence caps active users and companies (super admins are not counted)', async () => {
  const tenant = await server.call('POST', '/tenants', {
    token: superToken,
    body: { name: 'Acme', company: { name: 'Acme Pvt Ltd' }, admin: { email: 'admin@acme.test', name: 'Admin', password: PASSWORD } },
  });
  assert.equal(tenant.status, 201);
  const token = (await server.call('POST', '/auth/login', { body: { email: 'admin@acme.test', password: PASSWORD } })).body.accessToken;
  const ctx = { token, company: tenant.body.companyId };
  const addUser = (email) => server.call('POST', '/users', { ...ctx, body: { email, name: email, password: PASSWORD, role: 'viewer' } });

  const second = await addUser('two@acme.test');
  assert.equal(second.status, 201);
  assert.equal((await addUser('three@acme.test')).status, 403);
  assert.equal((await server.call('POST', '/companies', { ...ctx, body: { name: 'Plant 2' } })).status, 403);

  // Deactivating frees a seat; reactivating takes it back.
  assert.equal((await server.call('PATCH', `/users/${second.body.id}`, { ...ctx, body: { isActive: false } })).status, 204);
  assert.equal((await addUser('three@acme.test')).status, 201);
  assert.equal((await server.call('PATCH', `/users/${second.body.id}`, { ...ctx, body: { isActive: true } })).status, 403);
});

test('an expired licence blocks the API but not the health check', async () => {
  server.app.locals.license = { ...server.app.locals.license, expiresAt: '2020-01-01T00:00:00.000Z' };
  assert.equal((await server.call('GET', '/health')).status, 200);
  const res = await server.call('POST', '/auth/login', { body: { email: 'root@ampitics.test', password: PASSWORD } });
  assert.equal(res.status, 403);
  assert.match(res.body.error, /Licence expired/);
});
