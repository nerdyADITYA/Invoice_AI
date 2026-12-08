// Aditya: parse and validate a vendor spreadsheet (.xlsx or .csv) row by row, so users see every
// problem before anything is saved. Columns are matched by header name (see TEMPLATE_HEADERS).
// shortcut: fixed header names with aliases, no column-mapping screen; add mapping if customers' files vary a lot.
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { HttpError } from '../../middleware/errors.js';
import { vendorSchema } from './schemas.js';

export const MAX_IMPORT_ROWS = 5000;

const COLUMNS = {
  name: ['name', 'vendorname', 'suppliername', 'vendor', 'supplier'],
  code: ['code', 'vendorcode', 'suppliercode'],
  gstin: ['gstin', 'gstno', 'gstnumber', 'gst'],
  address: ['address'],
  contactPerson: ['contactperson', 'contact', 'contactname'],
  email: ['email', 'emailaddress'],
  phone: ['phone', 'mobile', 'phoneno', 'phonenumber'],
  purchaseLedger: ['purchaseledger', 'ledger'],
  paymentTerms: ['paymentterms', 'terms'],
};
const normalise = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');

async function readSheet(buffer) {
  const workbook = new ExcelJS.Workbook();
  // .xlsx files are zip archives ("PK\x03\x04"); anything else is read as CSV.
  const isXlsx = buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  try {
    if (isXlsx) await workbook.xlsx.load(buffer);
    // map keeps every CSV value as text (the default turns codes like "0012" into numbers).
    else await workbook.csv.read(Readable.from(buffer), { map: (v) => v });
  } catch {
    throw new HttpError(400, 'Could not read the file. Upload an .xlsx or .csv file.');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2) throw new HttpError(400, 'The file has no data rows');
  return sheet;
}

// Returns one entry per data row: { row, data, errors }.
export async function parseVendorFile(buffer, existing) {
  const sheet = await readSheet(buffer);
  const columnIndex = {};
  sheet.getRow(1).eachCell((cell, col) => {
    const field = Object.keys(COLUMNS).find((f) => COLUMNS[f].includes(normalise(cell.text)));
    if (field && !columnIndex[field]) columnIndex[field] = col;
  });
  if (!columnIndex.name) throw new HttpError(400, 'Missing column: Name');
  if (sheet.rowCount - 1 > MAX_IMPORT_ROWS) throw new HttpError(400, `At most ${MAX_IMPORT_ROWS} rows per import`);

  const seenGstin = new Set(existing.gstins);
  const seenCode = new Set(existing.codes);
  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const raw = Object.fromEntries(Object.entries(columnIndex).map(([field, col]) => [field, sheet.getRow(r).getCell(col).text.trim()]));
    if (Object.values(raw).every((v) => v === '')) continue;
    const parsed = vendorSchema.safeParse(raw);
    const errors = parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    const data = parsed.success ? parsed.data : raw;
    if (parsed.success && data.gstin) {
      if (seenGstin.has(data.gstin)) errors.push('gstin: already exists (in this file or for another vendor)');
      seenGstin.add(data.gstin);
    }
    if (parsed.success && data.code) {
      if (seenCode.has(data.code)) errors.push('code: already exists (in this file or for another vendor)');
      seenCode.add(data.code);
    }
    rows.push({ row: r, data, errors });
  }
  return rows;
}
