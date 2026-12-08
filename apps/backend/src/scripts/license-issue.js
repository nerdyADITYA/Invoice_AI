// Aditya: Ampitics-only. Issues a signed licence file for an on-prem customer.
// Usage: npm run license:issue -w apps/backend -- --key <license-private.pem> --customer "Acme Industries"
//        --expires 2027-12-31 --max-users 25 --max-companies 3 --out acme-license.json
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { signLicense } from '../modules/license/license.js';
import { uuidv7 } from '../utils/ids.js';

const { values: a } = parseArgs({
  options: {
    key: { type: 'string' },
    customer: { type: 'string' },
    expires: { type: 'string' },
    'max-users': { type: 'string' },
    'max-companies': { type: 'string' },
    out: { type: 'string' },
  },
});
for (const name of ['key', 'customer', 'expires', 'max-users', 'max-companies', 'out']) {
  if (!a[name]) throw new Error(`--${name} is required`);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(a.expires)) throw new Error('--expires must be YYYY-MM-DD');

// Valid through the end of the expiry day in India (23:59:59 IST).
const expiresAt = new Date(`${a.expires}T23:59:59+05:30`).toISOString();
const text = signLicense(
  {
    licenseId: uuidv7(),
    customer: a.customer,
    issuedAt: new Date().toISOString(),
    expiresAt,
    maxUsers: Number(a['max-users']),
    maxCompanies: Number(a['max-companies']),
  },
  readFileSync(a.key, 'utf8'),
);
writeFileSync(a.out, text, { flag: 'wx' });
console.log(`Licence written to ${a.out} (expires ${expiresAt})`);
