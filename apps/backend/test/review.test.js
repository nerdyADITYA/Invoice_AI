// Aditya: Week 4 API tests — extraction → working copy (vendor auto-link, validation), editing with field
// history and optimistic locking, roles, duplicates across invoices, re-validate and re-extract.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { processInvoice } from '../src/jobs/processInvoice.js';
import { createLocalStorage } from '../src/modules/documents/storage.js';
import { uuidv7 } from '../src/utils/ids.js';
import { hashPassword } from '../src/utils/passwords.js';
import { db, startApp } from './helpers.js';

const PASSWORD = 'correct-horse-battery';
const SUPPLIER = '27AAPFU0939F1ZV';
const BUYER = '24AAACK1234M1ZR';

let server;
let dir;
let storage;
const enqueued = [];
const A = {};
const as = (who) => ({ token: who.token, company: who.companyId });
const login = async (email) => (await server.call('POST', '/auth/login', { body: { email, password: PASSWORD } })).body.accessToken;

const f = (value) => ({ value, source: 'text', page: 1, bbox: [0.1, 0.1, 0.3, 0.12] });
const extraction = (number) => async () => ({
  engine: { text: ['text'], llm: 'ollama', model: 'test-model', promptVersion: 'v2' },
  pageCount: 1,
  pagesRead: 1,
  qrFound: false,
  header: {
    document_type: f('invoice'), supplier_name: f('Shree Ganesh Steels Pvt Ltd'), supplier_gstin: f(SUPPLIER), buyer_gstin: f(BUYER),
    place_of_supply: f('Gujarat'), invoice_number: f(number), invoice_date: f('2026-12-05'), currency: f('INR'), reverse_charge: f(false),
    taxable_amount: f(188200), igst: f(33876), grand_total: f(222076), amount_in_words: f('Rupees Two Lakh Twenty Two Thousand Seventy Six Only'),
    due_date: f('not a date'), // invalid AI values are dropped, not fatal
  },
  lineItems: [
    { description: f('MS Plate 10mm'), quantity: f(2.5), unit: f('MT'), rate: f(52000), taxable_value: f(130000), gst_rate: f(18), igst: f(23400) },
    { description: f('MS Angle'), quantity: f(1.2), unit: f('MT'), rate: f(48500), taxable_value: f(58200), gst_rate: f(18), igst: f(10476) },
  ],
  usage: { inputTokens: 1, outputTokens: 1, llmMs: 1, durationMs: 1 },
});

async function uploadAndExtract(number, bytes) {
  const up = await server.call('POST', '/invoices/upload', { ...as(A), file: Buffer.from(`%PDF-1.4\n${bytes}\n%%EOF\n`) });
  assert.equal(up.status, 201);
  await processInvoice({ invoiceId: up.body.invoiceId, attempt: 1, maxAttempts: 3 }, { db, storage, extract: extraction(number) });
  return up.body.invoiceId;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'invoice-ai-review-'));
  storage = createLocalStorage(dir);
  server = await startApp({ storage, queue: { enqueue: async (id) => enqueued.push(id) }, scanFile: async () => ({ clean: true }) });
  await db('users').insert({ id: uuidv7(), email: 'root@ampitics.test', name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true });
  const res = await server.call('POST', '/tenants', {
    token: await login('root@ampitics.test'),
    body: { name: 'Kadia', company: { name: 'Kadia Engg', gstin: BUYER }, admin: { email: 'admin@kadia.test', name: 'Admin', password: PASSWORD } },
  });
  Object.assign(A, res.body, { token: await login('admin@kadia.test') });
  await server.call('POST', '/users', { ...as(A), body: { email: 'viewer@kadia.test', name: 'Viewer', password: PASSWORD, role: 'viewer' } });
  A.viewer = { token: await login('viewer@kadia.test'), companyId: A.companyId };
  A.vendorId = (await server.call('POST', '/vendors', { ...as(A), body: { name: 'Shree Ganesh Steels', gstin: SUPPLIER } })).body.id;
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test('extraction becomes an editable working copy, linked to the vendor and validated', async () => {
  A.invoiceId = await uploadAndExtract('SGS/26-27/0412', 'first');
  const { body } = await server.call('GET', `/invoices/${A.invoiceId}`, as(A));
  assert.equal(body.status, 'needs_review');
  assert.equal(body.vendor.id, A.vendorId); // exact GSTIN → auto-linked
  assert.equal(body.values.grand_total, 222076);
  assert.equal(body.values.due_date, null);
  assert.equal(body.lineItems.length, 2);
  assert.equal(body.lineItems[0].quantity, 2.5);
  assert.equal(body.validation.failed, 0, JSON.stringify(body.validation.results.filter((r) => r.severity !== 'passed')));
  assert.ok(body.extraction.header.grand_total.bbox);
});

test('edits are saved field by field, re-validated and recorded in history', async () => {
  const before = (await server.call('GET', `/invoices/${A.invoiceId}`, as(A))).body;
  const lines = before.lineItems;
  const res = await server.call('PATCH', `/invoices/${A.invoiceId}`, {
    ...as(A),
    body: {
      rowVersion: before.rowVersion,
      fields: { grand_total: 222000, due_date: '2027-01-04', po_number: '  ' },
      lineItems: [{ ...lines[0], rate: 52001 }, { description: 'Freight', quantity: 1, rate: 500, taxable_value: 500 }],
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.values.grand_total, 222000);
  assert.equal(res.body.lineItems.length, 2);
  assert.equal(res.body.lineItems[1].description, 'Freight');
  const failed = res.body.validation.results.filter((r) => r.severity === 'failed').map((r) => r.ruleId);
  assert.ok(failed.includes('ARITH.TOTAL'));
  assert.ok(failed.includes('ARITH.LINE')); // 2.5 × 52001 ≠ 130000

  const history = (await server.call('GET', `/invoices/${A.invoiceId}/history`, as(A))).body;
  const fields = history.changes.map((c) => c.field);
  assert.ok(fields.includes('grand_total'));
  assert.ok(fields.includes('line 1 · rate'));
  assert.ok(fields.includes('line 2')); // MS Angle removed / Freight added
  assert.ok(!fields.includes('po_number')); // blank → null is no change
  const total = history.changes.find((c) => c.field === 'grand_total');
  assert.deepEqual([total.oldValue, total.newValue, total.by], ['222076', '222000', 'Admin']);
  assert.ok(history.actions.some((a) => a.action === 'invoice.edit'));

  // The version the client had is now stale.
  const stale = await server.call('PATCH', `/invoices/${A.invoiceId}`, { ...as(A), body: { rowVersion: before.rowVersion, fields: { grand_total: 1 } } });
  assert.equal(stale.status, 409);
});

test('only accountants/admins edit; bad values, foreign items and other companies’ vendors are refused', async () => {
  const { rowVersion } = (await server.call('GET', `/invoices/${A.invoiceId}`, as(A))).body;
  const patch = (body, who = A) => server.call('PATCH', `/invoices/${A.invoiceId}`, { ...as(who), body: { rowVersion, ...body } });
  assert.equal((await patch({ fields: { grand_total: 1 } }, A.viewer)).status, 403);
  assert.equal((await patch({ fields: { invoice_date: '05/12/2026' } })).status, 400);
  assert.equal((await patch({ fields: { unknown_field: 'x' } })).status, 400);
  assert.equal((await patch({ lineItems: [{ id: uuidv7(), description: 'x' }] })).status, 400);
  assert.equal((await patch({ vendorId: uuidv7() })).status, 400);
  assert.equal((await server.call('POST', `/invoices/${A.invoiceId}/validate`, as(A.viewer))).status, 403);
});

test('a second invoice with the same number from the same supplier in the same FY is a duplicate', async () => {
  const second = await uploadAndExtract('sgs 26-27 412', 'second');
  const { body } = await server.call('GET', `/invoices/${second}`, as(A));
  const dup = body.validation.results.find((r) => r.ruleId === 'DUP.NUMBER' && r.severity === 'failed');
  assert.equal(dup?.duplicateOf, A.invoiceId);

  // Changing the vendor away and re-validating updates the result; unlinking makes it an unknown vendor.
  const res = await server.call('PATCH', `/invoices/${second}`, { ...as(A), body: { rowVersion: body.rowVersion, vendorId: null, fields: { supplier_gstin: null, invoice_number: 'NEW-1' } } });
  assert.ok(res.body.validation.results.some((r) => r.ruleId === 'VENDOR.MATCH' && r.field === 'vendor'));
  assert.ok(!res.body.validation.results.some((r) => r.ruleId === 'DUP.NUMBER' && r.severity === 'failed'));
  assert.deepEqual(res.body.vendorSuggestions.map((v) => v.id), [A.vendorId]); // similar name is suggested
});

test('re-extract sends a reviewed invoice back to the queue; edits are blocked meanwhile', async () => {
  const res = await server.call('POST', `/invoices/${A.invoiceId}/reprocess`, as(A));
  assert.equal(res.body.status, 'queued');
  assert.ok(enqueued.includes(A.invoiceId));
  const { rowVersion } = (await server.call('GET', `/invoices/${A.invoiceId}`, as(A))).body;
  assert.equal((await server.call('PATCH', `/invoices/${A.invoiceId}`, { ...as(A), body: { rowVersion, fields: { grand_total: 1 } } })).status, 409);
  assert.equal((await server.call('POST', `/invoices/${A.invoiceId}/retry`, as(A))).status, 409); // retry is for failures only

  await processInvoice({ invoiceId: A.invoiceId, attempt: 1, maxAttempts: 3 }, { db, storage, extract: extraction('SGS/26-27/0412') });
  const after = (await server.call('GET', `/invoices/${A.invoiceId}`, as(A))).body;
  assert.equal(after.extraction.version, 2);
  assert.equal(after.values.grand_total, 222076); // working copy replaced by the new extraction
  assert.equal(after.vendor.id, A.vendorId);
});
