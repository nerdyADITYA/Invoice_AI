// Aditya: integration-test harness — resets the TEST database, starts the app on a random port,
// and wraps fetch. Refuses to run without TEST_DATABASE_URL because it drops every table.
import { once } from 'node:events';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL (tests drop all tables in that database)');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.JWT_SECRET ??= 'test-only-secret-that-is-at-least-32-chars';

export const { db, migrationConfig } = await import('../src/database/knex.js');
const { createApp } = await import('../src/app.js');

// Aditya: options are passed to createApp (e.g. { license }); the app is returned so tests can change app.locals.
export async function startApp(options) {
  await db.migrate.rollback(migrationConfig, true);
  await db.migrate.latest(migrationConfig);
  const app = createApp(options);
  const server = app.listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  // Aditya: `file` sends a Buffer as the raw body (uploads/imports); non-JSON responses come back as a Buffer.
  async function call(method, path, { token, company, body, cookie, file, headers: extra } = {}) {
    const headers = { 'Content-Type': file ? 'application/octet-stream' : 'application/json', ...extra };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (company) headers['X-Company-Id'] = company;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: file ?? (body && JSON.stringify(body)) });
    const raw = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get('content-type')?.includes('json');
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('refresh_token='));
    return { status: res.status, body: isJson ? JSON.parse(raw.toString()) : raw.length ? raw : null, headers: res.headers, cookie: setCookie?.split(';')[0] };
  }

  return {
    app,
    call,
    async close() {
      server.close();
      await db.destroy();
    },
  };
}
