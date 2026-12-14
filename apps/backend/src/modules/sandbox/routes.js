// Aditya: sandbox API — the whole product runs without accounts or storage. An upload is checked, scanned and
// read entirely in memory and the result goes straight back to the browser, which keeps the invoice for the
// visit. Nothing is written to a database or disk. Checks and Excel export work on data the browser sends.
import express, { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { HttpError } from '../../middleware/errors.js';
import { detectFileType } from '../documents/fileType.js';
import { invoicesWorkbook } from '../exports/excel.js';
import { scoreExtraction } from '../invoices/confidence.js';
import { financialYear, fromExtraction, HEADER_FIELDS, headerPatchSchema, ITEM_FIELDS, itemSchema, normaliseInvoiceNumber } from '../invoices/fields.js';
import { POSSIBLE_DUPLICATE_DAYS, validateInvoice } from '../validations/engine.js';
import { createLimiter } from './limits.js';

export const sandboxRoutes = Router();
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_INVOICES = 200; // per request to /validate and /export; a visit never holds more than this

// Dates are compared in Indian time, where the invoices are issued.
const todayInIndia = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const daysBetween = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

// Other invoices in the same visit, for duplicate checks (the server has no list of its own).
const otherSchema = z.object({
  id: z.string().max(64),
  invoice_number: z.string().max(100).nullable().optional(),
  irn: z.string().max(64).nullable().optional(),
  supplier_gstin: z.string().max(15).nullable().optional(),
  grand_total: z.number().nullable().optional(),
  invoice_date: z.string().max(10).nullable().optional(),
});
const invoiceSchema = z.object({ fields: headerPatchSchema, lineItems: z.array(itemSchema).max(500) });

// Same duplicate rules as the old database queries, run over the visit's other invoices.
function findDuplicates(inv, others) {
  const sameSupplier = (o) => Boolean(inv.supplier_gstin) && o.supplier_gstin === inv.supplier_gstin;
  return {
    irn: inv.irn ? others.filter((o) => o.irn === inv.irn) : [],
    number: inv.invoice_number_norm && inv.financial_year ? others.filter((o) => sameSupplier(o) && normaliseInvoiceNumber(o.invoice_number) === inv.invoice_number_norm && financialYear(o.invoice_date) === inv.financial_year) : [],
    possible:
      inv.grand_total !== null && inv.invoice_date
        ? others.filter((o) => sameSupplier(o) && o.grand_total === inv.grand_total && o.invoice_date && daysBetween(o.invoice_date, inv.invoice_date) <= POSSIBLE_DUPLICATE_DAYS && normaliseInvoiceNumber(o.invoice_number) !== inv.invoice_number_norm)
        : [],
  };
}

export function checkInvoice(fields, items, others = []) {
  const values = { ...Object.fromEntries(Object.keys(HEADER_FIELDS).map((k) => [k, null])), ...fields };
  const inv = { ...values, invoice_number_norm: normaliseInvoiceNumber(values.invoice_number), financial_year: financialYear(values.invoice_date) };
  const lines = items.map((it) => ({ ...Object.fromEntries(Object.keys(ITEM_FIELDS).map((k) => [k, null])), ...it }));
  // No company or vendor master in the sandbox: those rules are skipped (company GSTIN null, vendor undefined).
  return validateInvoice({ inv, items: lines, company: { gstin: null }, tenantGstins: new Map(), vendor: undefined, duplicates: findDuplicates(inv, others), today: todayInIndia() });
}

// Queue and per-visitor limits for the AI model (configurable via SANDBOX_CONCURRENCY, see limits.js).
const limiter = createLimiter({ concurrency: config.sandboxConcurrency });
sandboxRoutes.get('/status', (req, res) => res.json(limiter.status()));

sandboxRoutes.post('/extract', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
  const buffer = req.body;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, 'Send the invoice file as the request body');
  const type = detectFileType(buffer);
  if (!type) throw new HttpError(415, 'Only PDF, JPG and PNG files are accepted');
  const { scanFile, extract } = req.app.locals;
  if (scanFile) {
    const scan = await scanFile(buffer);
    if (!scan.clean) throw new HttpError(422, 'The file was rejected by the malware scanner');
  }
  let result;
  try {
    result = await limiter.run(req.ip, () => extract(buffer, type.mime));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err.name === 'UnrecoverableError') throw new HttpError(422, err.message);
    console.error('Extraction failed:', err.message); // the message never contains invoice content
    throw new HttpError(502, 'The AI could not read this invoice right now. Try again in a minute.');
  }
  const confidence = scoreExtraction(result);
  const fields = fromExtraction(HEADER_FIELDS, result.header);
  const lineItems = result.lineItems.map((item) => fromExtraction(ITEM_FIELDS, item));
  res.json({
    mimeType: type.mime,
    extraction: { engine: result.engine, header: result.header, lineItems: result.lineItems, confidence, qrFound: result.qrFound, pageCount: result.pageCount, pagesRead: result.pagesRead, usage: result.usage },
    fields,
    lineItems,
    validation: checkInvoice(fields, lineItems),
  });
});

sandboxRoutes.post('/validate', (req, res) => {
  const { invoice, others } = z.object({ invoice: invoiceSchema, others: z.array(otherSchema).max(MAX_INVOICES).default([]) }).parse(req.body);
  res.json(checkInvoice(invoice.fields, invoice.lineItems.map(({ id, ...it }) => it), others));
});

sandboxRoutes.post('/export', async (req, res) => {
  const { invoices } = z
    .object({ invoices: z.array(invoiceSchema.extend({ id: z.string().max(64), revision: z.number().int().min(1).max(1000).default(1), approvedAt: z.iso.date().nullable().default(null) })).min(1).max(MAX_INVOICES) })
    .parse(req.body);
  const rows = invoices.map((i) => ({ ...Object.fromEntries(Object.keys(HEADER_FIELDS).map((k) => [k, null])), ...i.fields, id: i.id, revision: i.revision, approved_at: i.approvedAt ? new Date(`${i.approvedAt}T00:00:00Z`) : null }));
  const file = await invoicesWorkbook(rows, new Map(invoices.map((i) => [i.id, i.lineItems.map(({ id, ...it }) => it)])));
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="invoices.xlsx"', 'Cache-Control': 'no-store' });
  res.send(file);
});
