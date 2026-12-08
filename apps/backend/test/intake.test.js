// Aditya: Week 2 tests — vendors (CRUD, roles, tenant isolation, spreadsheet import) and invoice intake
// (file-type check, duplicates, malware rejection, storage, queueing, retry, and the processing job).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { processInvoice } from '../src/jobs/processInvoice.js';
import { createLocalStorage } from '../src/modules/documents/storage.js';
import { uuidv7 } from '../src/utils/ids.js';
import { hashPassword } from '../src/utils/passwords.js';
import { db, startApp } from './helpers.js';

const PASSWORD = 'correct-horse-battery';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')]);
const EICAR_MARKER = Buffer.from('%PDF-1.4 pretend-virus');

let server;
let dir;
let storage;
const enqueued = [];
let queueDown = false;
const A = {};
const B = {};

const login = async (email) => (await server.call('POST', '/auth/login', { body: { email, password: PASSWORD } })).body.accessToken;
const as = (who) => ({ token: who.token, company: who.companyId });

async function createTenant(superToken, name, email) {
  const res = await server.call('POST', '/tenants', {
    token: superToken,
    body: { name, company: { name }, admin: { email, name: 'Admin', password: PASSWORD } },
  });
  return { ...res.body, token: await login(email) };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'invoice-ai-test-'));
  storage = createLocalStorage(dir);
  server = await startApp({
    storage,
    queue: {
      enqueue: async (id) => {
        if (queueDown) throw new Error('redis down');
        enqueued.push(id);
      },
    },
    // Fake scanner: anything containing the marker counts as infected.
    scanFile: async (buf) => (buf.includes(EICAR_MARKER) ? { clean: false, signature: 'Test-Signature' } : { clean: true }),
  });
  await db('users').insert({ id: uuidv7(), email: 'root@ampitics.test', name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true });
  const superToken = await login('root@ampitics.test');
  Object.assign(A, await createTenant(superToken, 'Alpha', 'admin@alpha.test'));
  Object.assign(B, await createTenant(superToken, 'Beta', 'admin@beta.test'));
  await server.call('POST', '/users', { ...as(A), body: { email: 'viewer@alpha.test', name: 'Viewer', password: PASSWORD, role: 'viewer' } });
  A.viewer = { token: await login('viewer@alpha.test'), company: A.companyId };
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test('vendors: create derives PAN and state; duplicates and bad GSTIN are refused', async () => {
  const created = await server.call('POST', '/vendors', { ...as(A), body: { name: 'ABC Industries', code: 'V001', gstin: '27aapfu0939f1zv', email: '' } });
  assert.equal(created.status, 201);
  const vendor = (await server.call('GET', `/vendors/${created.body.id}`, as(A))).body;
  assert.equal(vendor.gstin, '27AAPFU0939F1ZV');
  assert.equal(vendor.pan, 'AAPFU0939F');
  assert.equal(vendor.stateCode, '27');
  assert.equal(vendor.email, null);
  A.vendorId = created.body.id;

  assert.equal((await server.call('POST', '/vendors', { ...as(A), body: { name: 'Other', gstin: '27AAPFU0939F1ZV' } })).status, 409);
  assert.equal((await server.call('POST', '/vendors', { ...as(A), body: { name: 'Other', gstin: '27AAPFU0939F1ZW' } })).status, 400);
});

test('vendors: search, deactivate, viewer is read-only, other tenants cannot see them', async () => {
  const found = await server.call('GET', '/vendors?q=abc', as(A));
  assert.deepEqual(found.body.vendors.map((v) => v.name), ['ABC Industries']);
  assert.equal((await server.call('GET', '/vendors?q=%25', as(A))).body.total, 0);

  const patch = await server.call('PATCH', `/vendors/${A.vendorId}`, { ...as(A), body: { name: 'ABC Industries', code: 'V001', gstin: '27AAPFU0939F1ZV', status: 'inactive' } });
  assert.equal(patch.status, 204);
  assert.equal((await server.call('GET', '/vendors?status=inactive', as(A))).body.total, 1);

  assert.equal((await server.call('GET', '/vendors', A.viewer)).status, 200);
  assert.equal((await server.call('POST', '/vendors', { ...A.viewer, body: { name: 'X' } })).status, 403);

  assert.equal((await server.call('GET', `/vendors/${A.vendorId}`, as(B))).status, 404);
  assert.equal((await server.call('GET', '/vendors', as(B))).body.total, 0);
  const crossPatch = await server.call('PATCH', `/vendors/${A.vendorId}`, { ...as(B), body: { name: 'Hijack', status: 'active' } });
  assert.equal(crossPatch.status, 404);
});

test('vendor import: preview reports row errors; commit saves only valid rows', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Vendors');
  sheet.addRow(['Vendor Name', 'Vendor Code', 'GSTIN', 'Email', 'Phone']);
  sheet.addRow(['Good One', '0012', '', 'a@b.test', '98765 43210']);
  sheet.addRow(['', 'X1', '', '', '']); // missing name
  sheet.addRow(['Dup Code', '0012', '', '', '']); // duplicate within file
  sheet.addRow(['Existing GSTIN', '', '27AAPFU0939F1ZV', '', '']); // already a vendor
  sheet.addRow(['Bad Email', '', '', 'not-an-email', '']);
  sheet.addRow([]); // blank rows are skipped
  const file = Buffer.from(await workbook.xlsx.writeBuffer());

  const preview = await server.call('POST', '/vendors/import?commit=false', { ...as(A), file });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.valid, 1);
  assert.equal(preview.body.invalid, 4);
  assert.deepEqual(preview.body.rows.filter((r) => r.errors.length).map((r) => r.row), [3, 4, 5, 6]);
  assert.equal((await server.call('GET', '/vendors?q=Good', as(A))).body.total, 0, 'preview saves nothing');

  const commit = await server.call('POST', '/vendors/import?commit=true', { ...as(A), file });
  assert.equal(commit.body.imported, 1);
  const saved = (await server.call('GET', '/vendors?q=Good', as(A))).body.vendors[0];
  assert.equal(saved.code, '0012');
  assert.equal(saved.phone, '98765 43210');
});

test('vendor import: CSV keeps leading zeros; missing Name column is a clear error', async () => {
  const csv = Buffer.from('Name,Code\nCSV Vendor,007\n');
  const res = await server.call('POST', '/vendors/import?commit=true', { ...as(A), file: csv });
  assert.equal(res.body.imported, 1);
  assert.equal((await server.call('GET', '/vendors?q=CSV', as(A))).body.vendors[0].code, '007');

  const noName = await server.call('POST', '/vendors/import', { ...as(A), file: Buffer.from('Code\n1\n') });
  assert.equal(noName.status, 400);
  assert.match(noName.body.error, /Missing column: Name/);
});

test('upload: stores the original, queues it, and blocks exact duplicates', async () => {
  const res = await server.call('POST', '/invoices/upload', { ...as(A), file: PDF, headers: { 'X-File-Name': encodeURIComponent('../Bill №1.pdf') } });
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'queued');
  assert.ok(enqueued.includes(res.body.invoiceId));
  A.invoiceId = res.body.invoiceId;

  const detail = (await server.call('GET', `/invoices/${A.invoiceId}`, as(A))).body;
  assert.equal(detail.document.name, 'Bill №1.pdf');
  assert.equal(detail.document.mimeType, 'application/pdf');

  const original = await server.call('GET', `/invoices/${A.invoiceId}/document`, as(A));
  assert.equal(original.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(original.body.equals(PDF), 'original returned byte-for-byte');

  const dup = await server.call('POST', '/invoices/upload', { ...as(A), file: PDF });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.invoiceId, A.invoiceId);
  // Another tenant may upload the same file; it's their own document.
  assert.equal((await server.call('POST', '/invoices/upload', { ...as(B), file: PDF })).status, 201);
});

test('upload: wrong type, malware, empty body and viewer are refused', async () => {
  assert.equal((await server.call('POST', '/invoices/upload', { ...as(A), file: Buffer.from('MZ fake exe') })).status, 415);
  const infected = await server.call('POST', '/invoices/upload', { ...as(A), file: EICAR_MARKER });
  assert.equal(infected.status, 422);
  assert.ok(await db('audit_logs').where({ action: 'document.malware_rejected', tenant_id: A.tenantId }).first());
  assert.equal(await db('documents').where({ tenant_id: A.tenantId, size_bytes: EICAR_MARKER.length }).first(), undefined, 'infected file not stored');
  assert.equal((await server.call('POST', '/invoices/upload', { ...as(A), file: Buffer.alloc(0) })).status, 400);
  assert.equal((await server.call('POST', '/invoices/upload', { ...A.viewer, file: PNG })).status, 403);
});

test('invoices are isolated per tenant', async () => {
  assert.equal((await server.call('GET', `/invoices/${A.invoiceId}`, as(B))).status, 404);
  assert.equal((await server.call('GET', `/invoices/${A.invoiceId}/document`, as(B))).status, 404);
  const listB = await server.call('GET', '/invoices', as(B));
  assert.ok(listB.body.invoices.every((i) => i.id !== A.invoiceId));
});

test('if the queue is down the invoice is marked failed and can be retried', async () => {
  queueDown = true;
  const res = await server.call('POST', '/invoices/upload', { ...as(A), file: PNG });
  queueDown = false;
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'processing_failed');

  const retry = await server.call('POST', `/invoices/${res.body.invoiceId}/retry`, as(A));
  assert.equal(retry.body.status, 'queued');
  assert.ok(enqueued.includes(res.body.invoiceId));
  // Only failed invoices can be retried.
  assert.equal((await server.call('POST', `/invoices/${res.body.invoiceId}/retry`, as(A))).status, 409);
  assert.equal((await server.call('GET', '/invoices?status=queued', as(A))).body.total, 2);
});

test('processing job: success → needs_review; failures retry, then processing_failed', async () => {
  // Aditya: Week 3 — the AI service now returns fields with sources and boxes; the job stores a version.
  const field = (value) => ({ value, source: 'text', page: 1, bbox: [0.1, 0.1, 0.2, 0.12] });
  const ok = async () => ({
    engine: { text: ['text'], llm: 'ollama', model: 'test-model', promptVersion: 'v2' },
    pageCount: 1,
    pagesRead: 1,
    qrFound: false,
    header: { invoice_number: field('INV-9'), invoice_date: field('2026-12-05'), supplier_name: field('Acme'), grand_total: field(1180), amount_in_words: field('One Thousand One Hundred Eighty Only') },
    lineItems: [],
    usage: { inputTokens: 100, outputTokens: 50, llmMs: 900, durationMs: 1000 },
  });
  await processInvoice({ invoiceId: A.invoiceId, attempt: 1, maxAttempts: 3 }, { db, storage, extract: ok });
  assert.equal((await db('invoices').where('id', A.invoiceId).first()).status, 'needs_review');
  const detail = await server.call('GET', `/invoices/${A.invoiceId}`, as(A));
  assert.equal(detail.body.invoiceNumber, 'INV-9');
  assert.equal(detail.body.invoiceDate, '2026-12-05');
  assert.equal(detail.body.grandTotal, 1180);
  assert.equal(detail.body.extraction.version, 1);
  assert.equal(detail.body.extraction.header.supplier_name.value, 'Acme');
  assert.equal(detail.body.extraction.confidence.header.grand_total, 'high'); // found + words agree
  assert.equal(detail.body.extraction.usage.inputTokens, 100);
  assert.equal((await server.call('GET', `/invoices/${A.invoiceId}/extractions`, as(A))).body.extractions.length, 1);
  // Extractions are company data: another tenant cannot read them.
  assert.equal((await server.call('GET', `/invoices/${A.invoiceId}/extractions`, as(B))).status, 404);

  const [failing] = await db('invoices').where({ tenant_id: A.tenantId, status: 'queued' }).pluck('id');
  const boom = async () => {
    throw new Error('AI service returned 500');
  };
  await assert.rejects(processInvoice({ invoiceId: failing, attempt: 1, maxAttempts: 2 }, { db, storage, extract: boom }));
  assert.equal((await db('invoices').where('id', failing).first()).status, 'queued');
  await assert.rejects(processInvoice({ invoiceId: failing, attempt: 2, maxAttempts: 2 }, { db, storage, extract: boom }));
  const failed = await db('invoices').where('id', failing).first();
  assert.equal(failed.status, 'processing_failed');
  assert.equal(failed.last_error, 'AI service returned 500');

  // An unreadable document fails at once instead of using up retries.
  await server.call('POST', `/invoices/${failing}/retry`, as(A));
  const unreadable = async () => {
    throw Object.assign(new Error('Could not read the document: No text'), { name: 'UnrecoverableError' });
  };
  await assert.rejects(processInvoice({ invoiceId: failing, attempt: 1, maxAttempts: 3 }, { db, storage, extract: unreadable }));
  assert.equal((await db('invoices').where('id', failing).first()).status, 'processing_failed');

  // A stale job for an invoice that is no longer queued does nothing.
  await processInvoice({ invoiceId: A.invoiceId, attempt: 1, maxAttempts: 3 }, { db, storage, extract: boom });
  assert.equal((await db('invoices').where('id', A.invoiceId).first()).status, 'needs_review');
});
