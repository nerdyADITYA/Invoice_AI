// Aditya: checks the node:http AI client (replaced fetch so slow model runs are not cut off at 5 minutes):
// success, the 422 "unreadable" error that skips retries, other errors, and the timeout.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
// Aditya: client moved to the sandbox module with the conversion.
import { aiServiceClient } from '../src/modules/sandbox/aiClient.js';

let server, url;
before(async () => {
  server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString();
      if (body === 'slow') return setTimeout(() => res.end('{}'), 500);
      res.statusCode = body === 'bad' ? 422 : body === 'boom' ? 500 : 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(res.statusCode === 200 ? { got: body, auth: req.headers.authorization, type: req.headers['content-type'] } : { detail: 'blank page' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('AI client posts the bytes and returns the JSON', async () => {
  const extract = aiServiceClient({ url, token: 't', timeoutMs: 5000 });
  assert.deepEqual(await extract(Buffer.from('pdf'), 'application/pdf'), { got: 'pdf', auth: 'Bearer t', type: 'application/pdf' });
});

test('AI client errors: 422 is unrecoverable, 500 retries, timeout aborts', async () => {
  const extract = aiServiceClient({ url, token: 't', timeoutMs: 100 });
  await assert.rejects(extract(Buffer.from('bad'), 'image/png'), { name: 'UnrecoverableError', message: 'Could not read the document: blank page' });
  await assert.rejects(extract(Buffer.from('boom'), 'image/png'), (e) => e.name === 'Error' && e.message === 'AI service returned 500');
  await assert.rejects(extract(Buffer.from('slow'), 'image/png'), { message: 'AI service did not answer within 0 s' });
});
