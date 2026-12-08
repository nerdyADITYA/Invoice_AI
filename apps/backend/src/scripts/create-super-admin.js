// Aditya: one-off bootstrap of an Ampitics super admin, who then onboards tenants.
// Usage: SUPER_ADMIN_EMAIL=... SUPER_ADMIN_PASSWORD=... npm run create-super-admin -- "Full Name"
import { db } from '../database/knex.js';
import { audit } from '../modules/audit/audit.js';
import { emailSchema, nameSchema, passwordSchema } from '../modules/auth/schemas.js';
import { uuidv7 } from '../utils/ids.js';
import { hashPassword } from '../utils/passwords.js';

try {
  const email = emailSchema.parse(process.env.SUPER_ADMIN_EMAIL);
  const password = passwordSchema.parse(process.env.SUPER_ADMIN_PASSWORD);
  const name = nameSchema.parse(process.argv[2] ?? 'Super Admin');
  if (await db('users').where({ email }).first('id')) throw new Error(`User ${email} already exists`);
  const id = uuidv7();
  await db.transaction(async (trx) => {
    await trx('users').insert({ id, email, name, password_hash: await hashPassword(password), is_super_admin: true });
    await audit(trx, { userId: id, action: 'user.create_super_admin', entityType: 'user', entityId: id });
  });
  console.log(`Created super admin ${email}`);
} finally {
  await db.destroy();
}
