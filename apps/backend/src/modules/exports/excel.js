// Aditya: Week 5 — the Excel export file (plan module 8A): one sheet of invoice headers and one of line items,
// linked by invoice number, supplier GSTIN and invoice ID. Amounts are real numbers and dates real dates, so
// accountants can filter, sum and pivot without cleaning the file.
// shortcut: one fixed layout; add per-company column templates when a pilot asks for a specific import format.
import ExcelJS from 'exceljs';

const AMOUNT = '#,##0.00';
const DATE = 'dd-mm-yyyy';
// 'YYYY-MM-DD' → a date cell (UTC midnight, so the day never shifts with the server's time zone).
const date = (iso) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

const HEADER_COLUMNS = [
  ['Invoice no', (i) => i.invoice_number, 20],
  ['Invoice date', (i) => date(i.invoice_date), 13, DATE],
  ['Document type', (i) => i.document_type, 13],
  ['Supplier (as on invoice)', (i) => i.supplier_name, 32],
  ['Supplier GSTIN', (i) => i.supplier_gstin, 18],
  ['Vendor', (i) => i.vendor_name, 28],
  ['Vendor code', (i) => i.vendor_code, 12],
  ['Purchase ledger', (i) => i.purchase_ledger, 20],
  ['Buyer GSTIN', (i) => i.buyer_gstin, 18],
  ['Place of supply', (i) => i.place_of_supply, 16],
  ['Reverse charge', (i) => (i.reverse_charge === null ? null : i.reverse_charge ? 'Yes' : 'No'), 9],
  ['PO number', (i) => i.po_number, 16],
  ['Due date', (i) => date(i.due_date), 13, DATE],
  ['Taxable amount', (i) => i.taxable_amount, 15, AMOUNT],
  ['CGST', (i) => i.cgst, 13, AMOUNT],
  ['SGST', (i) => i.sgst, 13, AMOUNT],
  ['IGST', (i) => i.igst, 13, AMOUNT],
  ['Cess', (i) => i.cess, 11, AMOUNT],
  ['Other charges', (i) => i.other_charges, 13, AMOUNT],
  ['TCS', (i) => i.tcs, 11, AMOUNT],
  ['Round off', (i) => i.round_off, 10, AMOUNT],
  ['Grand total', (i) => i.grand_total, 15, AMOUNT],
  ['Currency', (i) => i.currency, 9],
  ['IRN', (i) => i.irn, 30],
  ['Revision', (i) => i.revision, 9],
  ['Approved by', (i) => i.approved_by_name, 18],
  ['Approved on', (i) => i.approved_at, 13, DATE],
  ['Invoice ID', (i) => i.id, 38],
];

const LINE_COLUMNS = [
  ['Invoice no', (l, i) => i.invoice_number, 20],
  ['Supplier GSTIN', (l, i) => i.supplier_gstin, 18],
  ['Line', (l) => l.line, 6],
  ['Description', (l) => l.description, 40],
  ['HSN/SAC', (l) => l.hsn_sac, 11],
  ['Quantity', (l) => l.quantity, 10, '#,##0.####'],
  ['Unit', (l) => l.unit, 7],
  ['Rate', (l) => l.rate, 13, '#,##0.00##'],
  ['Discount', (l) => l.discount, 11, AMOUNT],
  ['Taxable value', (l) => l.taxable_value, 15, AMOUNT],
  ['GST %', (l) => l.gst_rate, 7],
  ['CGST', (l) => l.cgst, 12, AMOUNT],
  ['SGST', (l) => l.sgst, 12, AMOUNT],
  ['IGST', (l) => l.igst, 12, AMOUNT],
  ['Cess', (l) => l.cess, 11, AMOUNT],
  ['Total', (l) => l.total, 15, AMOUNT],
  ['Invoice ID', (l, i) => i.id, 38],
];

// Strip characters forbidden in XML 1.0 (e.g. U+FFFE soft-hyphen markers from PDFium) so xl/sharedStrings.xml
// is always valid XML and Excel never discards the string table on open.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const cleanCell = (v) => (typeof v === 'string' ? v.replace(INVALID_XML_CHARS, '') : v ?? null);

function addSheet(workbook, name, columns, rows) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map(([header, , width, numFmt]) => ({ header, width, style: numFmt ? { numFmt } : {} }));
  sheet.getRow(1).font = { bold: true };
  // Values are written as plain cells (never formulas), so extracted text cannot run as an Excel formula.
  for (const args of rows) sheet.addRow(columns.map(([, value]) => cleanCell(value(...args))));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

// invoices: header values (fromDb form) plus id, revision, vendor_*, approved_*; itemsByInvoice: Map id → item values.
export async function invoicesWorkbook(invoices, itemsByInvoice) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Invoice AI';
  addSheet(workbook, 'Invoices', HEADER_COLUMNS, invoices.map((i) => [i]));
  addSheet(workbook, 'Line items', LINE_COLUMNS, invoices.flatMap((i) => (itemsByInvoice.get(i.id) ?? []).map((l, n) => [{ ...l, line: n + 1 }, i])));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
