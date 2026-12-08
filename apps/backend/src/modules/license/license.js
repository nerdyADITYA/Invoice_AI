// Aditya: on-premise licensing (plan section 11/12). A licence is a JSON payload signed with
// Ampitics' Ed25519 private key; the matching public key ships inside the release image.
// It deters casual over-use; it cannot stop someone who modifies the image itself.
import { createPublicKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';

export const PUBLIC_KEY_URL = new URL('./public-key.pem', import.meta.url);

const payloadSchema = z.object({
  licenseId: z.string().min(1),
  customer: z.string().min(1),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  maxUsers: z.number().int().positive(),
  maxCompanies: z.number().int().positive(),
});

export function signLicense(payload, privateKeyPem) {
  const data = Buffer.from(JSON.stringify(payloadSchema.parse(payload)));
  return JSON.stringify({ payload: data.toString('base64url'), signature: sign(null, data, privateKeyPem).toString('base64url') }, null, 2);
}

export function verifyLicense(text, publicKeyPem) {
  const { payload, signature } = JSON.parse(text);
  const data = Buffer.from(String(payload), 'base64url');
  if (!verify(null, data, createPublicKey(publicKeyPem), Buffer.from(String(signature), 'base64url'))) {
    throw new Error('Licence signature is invalid');
  }
  return payloadSchema.parse(JSON.parse(data.toString('utf8')));
}

// Cloud deployments run without a licence file (returns null).
export function loadLicense(path) {
  if (!path) return null;
  if (!existsSync(PUBLIC_KEY_URL)) throw new Error('This release has no licence public key, so it cannot run with LICENSE_FILE');
  return verifyLicense(readFileSync(path, 'utf8'), readFileSync(PUBLIC_KEY_URL, 'utf8'));
}

export const isExpired = (license, now = new Date()) => new Date(license.expiresAt) < now;

// Call inside the transaction that adds an active user or company. excludeUserId: the user being reactivated.
export async function assertWithinLicense(trx, license, kind, excludeUserId = null) {
  if (!license) return;
  const [limit, query] =
    kind === 'users'
      ? [license.maxUsers, trx('users').where({ is_active: true, is_super_admin: false }).modify((q) => excludeUserId && q.whereNot('id', excludeUserId))]
      : [license.maxCompanies, trx('companies').where('status', 'active')];
  const [{ n }] = await query.count({ n: '*' });
  if (Number(n) >= limit) throw new HttpError(403, `Your licence allows ${limit} active ${kind}. Contact Ampitics to extend it.`);
}
