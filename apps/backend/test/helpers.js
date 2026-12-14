// Aditya: test harness — sandbox conversion: no database to reset any more; starts the app on a random port
// with the given fake services and wraps fetch.
import { once } from 'node:events';
import { createApp } from '../src/app.js';

export async function startApp(options) {
  const app = createApp(options);
  const server = app.listen(0);
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  // `file` sends a Buffer as the raw body (uploads); non-JSON responses come back as a Buffer.
  async function call(method, path, { body, file } = {}) {
    const headers = { 'Content-Type': file ? 'application/octet-stream' : 'application/json' };
    const res = await fetch(base + path, { method, headers, body: file ?? (body && JSON.stringify(body)) });
    const raw = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get('content-type')?.includes('json');
    return { status: res.status, body: isJson ? JSON.parse(raw.toString()) : raw.length ? raw : null, headers: res.headers };
  }

  return { app, call, close: () => server.close() };
}
