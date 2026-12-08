// Aditya: Ampitics-only, run once. Creates the Ed25519 licence signing key pair: the private key goes
// to a folder you choose (keep it in a vault, never in git); the public key is written into the backend
// so every release image can verify licences.
// Usage: npm run license:keygen -w apps/backend -- <folder-for-private-key> [--force]
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_KEY_URL } from '../modules/license/license.js';

const [outDir] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!outDir) throw new Error('Usage: license-keygen <folder-for-private-key> [--force]');
if (existsSync(PUBLIC_KEY_URL) && !process.argv.includes('--force')) {
  throw new Error('A licence public key already exists. Replacing it invalidates every licence already issued; pass --force if that is intended.');
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const privatePath = join(resolve(outDir), 'license-private.pem');
// 'wx' refuses to overwrite an existing private key.
writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
writeFileSync(PUBLIC_KEY_URL, publicKey.export({ type: 'spki', format: 'pem' }));
console.log(`Private key: ${privatePath}\nPublic key: ${fileURLToPath(PUBLIC_KEY_URL)} (commit this one)`);
