// Aditya: Week 5 API tests — submit (blocked by failed checks unless an admin overrides), approval limits,
// segregation of duties, reject with reason, revision of approved invoices, and Excel export batches.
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
const SUPPLIER = '27AAPFU0939F1ZV';
const BUYER = '24AAACK1234M1ZR';

let server;
let dir;
let storage;
const U = {}; // users: admin, approver (limit ₹1,00,000), boss (no limit), viewer
const as = (who) => ({ token: who.token, company: U.companyId });
const login = async (email) => (await server.call('POST', '/auth/login', { body: { email, password: PASSWORD } })).body.accessToken;
const post = (who, path, body) => server.call('POST', path, { ...as(who), body });

const f = (value) => ({ value, source: 'text', page: 1, bbox: [0.1, 0.1, 0.3, 0.12] });
const extraction = (number) => async () => ({
  engine: { text: ['text'], llm: 'ollama', model: 'test-model', promptVersion: 'v3' },
  pageCount: 1,
  pagesRead: 1,
  qrFound: false,
  header: {
    document_type: f('invoice'), supplier_name: f('Shree Ganesh Steels Pvt Ltd'), supplier_gstin: f(SUPPLIER), buyer_gstin: f(BUYER),
    place_of_supply: f('Gujarat'), invoice_number: f(number), invoice_date: f('2026-12-05'), currency: f('INR'), reverse_charge: f(false),
    taxable_amount: f(188200), igst: f(33876), grand_total: f(222076), amount_in_words: f('Rupees Two Lakh Twenty Two Thousand Seventy Six Only'),
  },
  lineItems: [
    { description: f('MS Plate 10mm'), hsn_sac: f('7208'), quantity: f(2.5), unit: f('MT'), rate: f(52000), taxable_value: f(130000), gst_rate: f(18), igst: f(23400) },
    { description: f('MS Angle'), hsn_sac: f('7216'), quantity: f(1.2), unit: f('MT'), rate: f(48500), taxable_value: f(58200), gst_rate: f(18), igst: f(10476) },
  ],
  usage: { inputTokens: 1, outputTokens: 1, llmMs: 1, durationMs: 1 },
});

async function newInvoice(number) {
  const up = await server.call('POST', '/invoices/upload', { ...as(U.admin), file: Buffer.from(`%PDF-1.4\n${number}\n%%EOF\n`) });
  assert.equal(up.status, 201);
  await processInvoice({ invoiceId: up.body.invoiceId, attempt: 1, maxAttempts: 3 }, { db, storage, extract: extraction(number) });
  return up.body.invoiceId;
}
const get = async (id) => (await server.call('GET', `/invoices/${id}`, as(U.admin))).body;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'invoice-ai-approvals-'));
  storage = createLocalStorage(dir);
  server = await startApp({ storage, queue: { enqueue: async () => {} }, scanFile: async () => ({ clean: true }) });
  await db('users').insert({ id: uuidv7(), email: 'root@ampitics.test', name: 'Root', password_hash: await hashPassword(PASSWORD), is_super_admin: true });
  const res = await server.call('POST', '/tenants', {
    token: await login('root@ampitics.test'),
    body: { name: 'Kadia', company: { name: 'Kadia Engg', gstin: BUYER }, admin: { email: 'admin@kadia.test', name: 'Admin', password: PASSWORD } },
  });
  U.companyId = res.body.companyId;
  U.admin = { token: await login('admin@kadia.test') };
  for (const [key, role, limit] of [['approver', 'approver', 100000], ['boss', 'approver', null], ['viewer', 'viewer', null]]) {
    const created = await server.call('POST', '/users', { ...as(U.admin), body: { email: `${key}@kadia.test`, name: key, password: PASSWORD, role } });
    if (limit !== null) assert.equal((await server.call('PATCH', `/users/${created.body.id}`, { ...as(U.admin), body: { approvalLimit: limit } })).status, 204);
    U[key] = { token: await login(`${key}@kadia.test`) };
  }
  await server.call('POST', '/vendors', { ...as(U.admin), body: { name: 'Shree Ganesh Steels', code: 'SGS01', gstin: SUPPLIER, purchaseLedger: 'Steel purchases' } });
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test('submit → limit → reject → segregation of duties → approve', async () => {
  const id = (U.invoiceId = await newInvoice('SGS/26-27/0412'));
  assert.equal((await get(id)).validation.failed, 0);
  assert.equal((await post(U.viewer, `/invoices/${id}/submit`)).status, 403);
  assert.equal((await post(U.approver, `/invoices/${id}/approve`)).status, 409); // not submitted yet

  let res = await post(U.admin, `/invoices/${id}/submit`);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'pending_approval');
  assert.equal(res.body.submitted.by, 'Admin');
  // Pending invoices are read-only.
  assert.equal((await server.call('PATCH', `/invoices/${id}`, { ...as(U.admin), body: { rowVersion: res.body.rowVersion, fields: { po_number: 'X' } } })).status, 409);

  res = await post(U.approver, `/invoices/${id}/approve`);
  assert.equal(res.status, 403);
  assert.match(res.body.error, /above your approval limit/);

  assert.equal((await post(U.approver, `/invoices/${id}/reject`, {})).status, 400); // reason required
  res = await post(U.approver, `/invoices/${id}/reject`, { reason: 'PO number missing' });
  assert.equal(res.body.status, 'needs_review');
  assert.equal(res.body.rejectionReason, 'PO number missing');

  // The admin edits and resubmits, so the admin may not approve it; another approver can.
  res = await server.call('PATCH', `/invoices/${id}`, { ...as(U.admin), body: { rowVersion: res.body.rowVersion, fields: { po_number: 'PO-7781' } } });
  assert.equal(res.status, 200);
  res = await post(U.admin, `/invoices/${id}/submit`);
  assert.equal(res.body.rejectionReason, null);
  res = await post(U.admin, `/invoices/${id}/approve`);
  assert.equal(res.status, 403);
  assert.match(res.body.error, /segregation of duties/);
  res = await post(U.boss, `/invoices/${id}/approve`);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'approved');
  assert.equal(res.body.approved.by, 'boss');

  const history = (await server.call('GET', `/invoices/${id}/history`, as(U.admin))).body.actions;
  assert.ok(history.some((a) => a.details?.reason === 'PO number missing' && a.details.to === 'needs_review'));
});

test('a company admin can allow self-approval; the change is audited', async () => {
  const id = await newInvoice('SGS/26-27/0413');
  const { rowVersion } = await get(id);
  await server.call('PATCH', `/invoices/${id}`, { ...as(U.admin), body: { rowVersion, fields: { po_number: 'PO-1' } } });
  await post(U.admin, `/invoices/${id}/submit`);
  assert.equal((await post(U.admin, `/invoices/${id}/approve`)).status, 403);
  assert.equal((await server.call('PATCH', `/companies/${U.companyId}/approval-settings`, { ...as(U.approver), body: { allowSelfApproval: true } })).status, 403);
  assert.equal((await server.call('PATCH', `/companies/${U.companyId}/approval-settings`, { ...as(U.admin), body: { allowSelfApproval: true } })).status, 204);
  assert.equal((await post(U.admin, `/invoices/${id}/approve`)).status, 200);
  await server.call('PATCH', `/companies/${U.companyId}/approval-settings`, { ...as(U.admin), body: { allowSelfApproval: false } });
  assert.equal((await db('audit_logs').where({ action: 'company.approval_settings' }).count({ n: '*' }))[0].n, 2);
});

test('failed checks block submit unless a company admin gives an override reason', async () => {
  const id = await newInvoice('SGS/26-27/0414');
  const { rowVersion } = await get(id);
  const res = await server.call('PATCH', `/invoices/${id}`, { ...as(U.admin), body: { rowVersion, fields: { grand_total: 1 } } });
  assert.ok(res.body.validation.failed > 0);
  assert.equal((await post(U.admin, `/invoices/${id}/submit`)).status, 409);
  const submitted = await post(U.admin, `/invoices/${id}/submit`, { overrideReason: 'Supplier printed a wrong total; confirmed by phone' });
  assert.equal(submitted.body.status, 'pending_approval');
  const changes = (await db('audit_logs').where({ entity_id: id, action: 'invoice.status_change' })).map((a) => (typeof a.details === 'string' ? JSON.parse(a.details) : a.details));
  const submit = changes.find((d) => d.to === 'pending_approval');
  assert.equal(submit.overrideReason, 'Supplier printed a wrong total; confirmed by phone');
  assert.ok(submit.failedChecks > 0);
});

test('revising an approved invoice keeps a snapshot and needs approval again', async () => {
  const id = U.invoiceId;
  assert.equal((await post(U.admin, `/invoices/${id}/revise`, {})).status, 400);
  let res = await post(U.admin, `/invoices/${id}/revise`, { reason: 'Wrong PO number' });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'needs_review');
  assert.equal(res.body.revision, 2);
  assert.equal(res.body.approved, null);
  const snap = await db('invoice_revisions').where({ invoice_id: id, revision: 1 }).first();
  assert.equal((typeof snap.snapshot === 'string' ? JSON.parse(snap.snapshot) : snap.snapshot).values.po_number, 'PO-7781');
  // The admin's edits were in revision 1, so with no edits in revision 2 the admin may approve it.
  await post(U.admin, `/invoices/${id}/submit`);
  res = await post(U.admin, `/invoices/${id}/approve`);
  assert.equal(res.status, 200);
});

test('export stamps approved invoices into a batch; the file has headers and lines; exported invoices are locked', async () => {
  assert.equal((await post(U.viewer, '/exports', {})).status, 403);
  assert.equal((await post(U.admin, '/exports', { from: '2026-12-10' })).status, 400); // none in range
  const created = await post(U.admin, '/exports', { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(created.status, 201);
  assert.equal(created.body.invoiceCount, 2); // 0412 and 0413 are approved; 0414 is still pending
  assert.equal((await post(U.admin, '/exports', {})).status, 400); // nothing left to export

  const list = (await server.call('GET', '/exports', as(U.admin))).body;
  assert.equal(list.batches[0].invoiceCount, 2);
  assert.equal(list.pendingInvoices, 0);

  const file = await server.call('GET', `/exports/${created.body.id}/file`, as(U.admin));
  assert.equal(file.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file.body);
  const invoices = book.getWorksheet('Invoices');
  const header = invoices.getRow(1).values;
  const col = (name) => header.indexOf(name);
  assert.equal(invoices.rowCount, 3);
  const row = invoices.getRow(2).values;
  assert.equal(row[col('Invoice no')], 'SGS/26-27/0412');
  assert.equal(row[col('Grand total')], 222076);
  assert.equal(row[col('Vendor code')], 'SGS01');
  assert.equal(row[col('Purchase ledger')], 'Steel purchases');
  assert.equal(row[col('Revision')], 2);
  assert.deepEqual(row[col('Invoice date')], new Date('2026-12-05T00:00:00Z'));
  assert.equal(book.getWorksheet('Line items').rowCount, 5);

  const exported = await get(U.invoiceId);
  assert.equal(exported.exported.batchId, created.body.id);
  const res = await post(U.admin, `/invoices/${U.invoiceId}/revise`, { reason: 'late fix' });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /already exported/);
});

// Aditya: Week 6 dashboard summary — exported invoices are counted apart from approved ones, the month's
// figures cover this company's uploads, and invoices waiting on someone are listed.
test('dashboard summary', async () => {
  const res = await server.call('GET', '/invoices/summary', as(U.viewer));
  assert.equal(res.status, 200);
  const { byStatus, thisMonth, topVendors, waiting } = res.body;
  const list = (await server.call('GET', '/invoices', as(U.admin))).body;
  assert.equal(byStatus.exported, 2);
  assert.equal(byStatus.approved, 0);
  assert.equal(Object.values(byStatus).reduce((a, b) => a + b, 0), list.total);
  assert.equal(thisMonth.invoices, list.total);
  assert.ok(waiting.some((i) => i.invoiceNumber === 'SGS/26-27/0414' && i.status === 'pending_approval'));
  assert.ok(topVendors[0].value >= 222076);
});
