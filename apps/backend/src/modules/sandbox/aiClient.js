// Aditya: sandbox conversion — the AI service client, moved here from the old queue job (jobs/processInvoice.js,
// removed with the database). Unchanged: it sends the document bytes and returns the extraction.
import http from 'node:http';
import https from 'node:https';

// Calls the internal AI service with the document bytes. 422 means the document itself can't be read.
// Aditya: uses node:http instead of fetch because fetch drops a request after 5 minutes without response
// headers, well before aiServiceTimeoutMs; on a busy CPU-only model an invoice can wait longer than that.
export const aiServiceClient = ({ url, token, timeoutMs }) =>
  async function extract(buffer, mimeType) {
    const { status, body } = await postBuffer(`${url}/internal/v1/extract-invoice`, buffer, { Authorization: `Bearer ${token}`, 'Content-Type': mimeType }, timeoutMs);
    const json = () => {
      try {
        return JSON.parse(body);
      } catch {
        return null;
      }
    };
    if (status < 200 || status >= 300) {
      const detail = json()?.detail;
      const err = new Error(detail && status === 422 ? `Could not read the document: ${detail}` : `AI service returned ${status}`);
      if (status === 422) err.name = 'UnrecoverableError'; // BullMQ skips remaining attempts for this name
      throw err;
    }
    const result = json();
    if (!result) throw new Error('AI service returned invalid JSON');
    return result;
  };

function postBuffer(target, buffer, headers, timeoutMs) {
  const { request } = target.startsWith('https:') ? https : http;
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const req = request(target, { method: 'POST', headers: { ...headers, 'Content-Length': buffer.length }, signal }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', (err) => reject(signal.aborted ? new Error(`AI service did not answer within ${Math.round(timeoutMs / 1000)} s`) : err));
    req.end(buffer);
  });
}
