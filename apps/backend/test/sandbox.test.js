// Aditya: sandbox API tests — an upload is read and checked without touching disk, unsupported files are
// refused, duplicates are found among the visit's own invoices, Excel export works from sent data, and the
// per-visitor limits hold.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { createLimiter } from '../src/modules/sandbox/limits.js';
import { startApp } from './helpers.js';

const SUPPLIER = '27AAPFU0939F1ZV';
const f = (value) => ({ value, source: 'text', page: 1, bbox: [0.1, 0.1, 0.3, 0.12] });
const extraction = {
  engine: { text: ['text'], llm: 'ollama', model: 'test-model', promptVersion: 'v5' },
  pageCount: 1,
  pagesRead: 1,
  qrFound: false,
  header: {
    document_type: f('invoice'), supplier_name: f('Vardhman Castings Pvt Ltd'), supplier_gstin: f(SUPPLIER), place_of_supply: f('Maharashtra (27)'),
    invoice_number: f('VC/26-27/0101'), invoice_date: f('2026-12-01'), currency: f('INR'), reverse_charge: f(false),
    taxable_amount: f(10000), cgst: f(900), sgst: f(900), grand_total: f(11800), amount_in_words: f('Rupees Eleven Thousand Eight Hundred Only'),
  },
  lineItems: [{ description: f('Grey iron casting'), hsn_sac: f('7325'), quantity: f(10), unit: f('NOS'), rate: f(1000), taxable_value: f(10000), gst_rate: f(18), cgst: f(900), sgst: f(900), total: f(11800) }],
  usage: { inputTokens: 1, outputTokens: 1, llmMs: 1, durationMs: 1 },
};
const PDF = Buffer.from('%PDF-1.4\nsandbox\n%%EOF\n');

let server;
let received;
before(async () => {
  server = await startApp({
    extract: async (buffer, mime) => {
      received = { bytes: buffer.length, mime };
      return extraction;
    },
  });
});
after(() => server.close());

test('an upload is read and checked in memory: nothing is written to disk', async () => {
  // Any file write during the request fails the test.
  const names = ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream'];
  const saved = Object.fromEntries(names.map((n) => [n, fs[n]]));
  const savedPromises = { writeFile: fs.promises.writeFile, appendFile: fs.promises.appendFile };
  const writes = [];
  for (const n of names) fs[n] = (...args) => (writes.push(String(args[0])), saved[n](...args));
  for (const n of Object.keys(savedPromises)) fs.promises[n] = (...args) => (writes.push(String(args[0])), savedPromises[n](...args));
  syncBuiltinESMExports();
  try {
    const res = await server.call('POST', '/sandbox/extract', { file: PDF });
    assert.equal(res.status, 200);
    assert.deepEqual(received, { bytes: PDF.length, mime: 'application/pdf' });
    assert.equal(res.body.fields.invoice_number, 'VC/26-27/0101');
    assert.equal(res.body.lineItems[0].taxable_value, 10000);
    assert.equal(res.body.validation.failed, 0);
    assert.ok(res.body.extraction.confidence.header.invoice_number);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  } finally {
    Object.assign(fs, saved);
    Object.assign(fs.promises, savedPromises);
    syncBuiltinESMExports();
  }
  assert.deepEqual(writes, []);
});

test('only PDF, JPG and PNG are accepted', async () => {
  assert.equal((await server.call('POST', '/sandbox/extract', { file: Buffer.from('hello') })).status, 415);
});

test('duplicates are found among the visit’s own invoices', async () => {
  const fields = { supplier_gstin: SUPPLIER, invoice_number: 'VC/26-27/0101', invoice_date: '2026-12-01', taxable_amount: 10000, grand_total: 11800, supplier_name: 'Vardhman' };
  const others = [{ id: 'a', invoice_number: 'vc 26-27 101', supplier_gstin: SUPPLIER, grand_total: 11800, invoice_date: '2026-12-01' }];
  const res = await server.call('POST', '/sandbox/validate', { body: { invoice: { fields, lineItems: [] }, others } });
  assert.equal(res.status, 200);
  assert.ok(res.body.results.some((r) => r.ruleId === 'DUP.NUMBER'));
  const alone = await server.call('POST', '/sandbox/validate', { body: { invoice: { fields, lineItems: [] } } });
  assert.ok(!alone.body.results.some((r) => /uplicate/.test(r.message ?? '')));
});

test('Excel export is built from the sent invoices and strips invalid XML characters', async () => {
  const res = await server.call('POST', '/sandbox/export', {
    body: { invoices: [{ id: 'inv-1', fields: { invoice_number: 'VC/26-27/0101', grand_total: 11800 }, lineItems: [{ description: 'TL\ufffeSG1218MPE\u0000', taxable_value: 10000 }], approvedAt: '2026-12-02' }] },
  });
  assert.equal(res.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(res.body);
  assert.equal(book.getWorksheet('Invoices').rowCount, 2);
  assert.equal(book.getWorksheet('Line items').rowCount, 2);
  assert.equal(book.getWorksheet('Line items').getRow(2).getCell(4).value, 'TLSG1218MPE');
});

test('limits: one invoice in flight per visitor, an hourly cap, and a bounded queue', async () => {
  let clock = 0;
  const limiter = createLimiter({ concurrency: 1, maxWaiting: 1, perHour: 2, now: () => clock });
  let release;
  const first = limiter.run('a', () => new Promise((r) => (release = r)));
  await assert.rejects(limiter.run('a', async () => 1), /still being read/);
  const second = limiter.run('b', async () => 'b done'); // waits behind a
  await assert.rejects(limiter.run('c', async () => 1), /busy/);
  assert.deepEqual(limiter.status(), { running: 1, waiting: 1 });
  release('a done');
  assert.equal(await first, 'a done');
  assert.equal(await second, 'b done');
  await limiter.run('a', async () => 1);
  await assert.rejects(limiter.run('a', async () => 1), /per hour/);
  clock += 3_600_001;
  assert.equal(await limiter.run('a', async () => 'ok again'), 'ok again');
});
