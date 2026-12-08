// Aditya: Week 3 read-only view of the latest extraction: header fields and line items, each with its
// check-based confidence (text + colour, never colour alone). Editing and highlighting arrive in Week 4.
import { formatInr } from '../utils/format.js';

const LEVELS = {
  verified: ['Verified', 'bg-emerald-100 text-emerald-800'],
  high: ['High', 'bg-green-100 text-green-800'],
  medium: ['Medium', 'bg-amber-100 text-amber-800'],
  low: ['Low', 'bg-red-100 text-red-800'],
};
const AMOUNTS = new Set(['subtotal', 'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off', 'grand_total', 'rate', 'taxable_value', 'total']);
// MySQL's JSON column re-sorts object keys, so fields are shown in the extraction schema's order.
const HEADER_ORDER = [
  'document_type', 'supplier_name', 'supplier_gstin', 'supplier_address', 'supplier_state', 'buyer_name', 'buyer_gstin', 'buyer_address',
  'place_of_supply', 'invoice_number', 'invoice_date', 'due_date', 'po_number', 'payment_terms', 'currency', 'irn', 'ack_number', 'ack_date',
  'reverse_charge', 'original_invoice_number', 'subtotal', 'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges',
  'tcs', 'round_off', 'grand_total', 'amount_in_words',
];
const LINE_COLUMNS = ['description', 'hsn_sac', 'quantity', 'unit', 'rate', 'taxable_value', 'gst_rate', 'cgst', 'sgst', 'igst', 'total'];
const LABELS = { hsn_sac: 'HSN/SAC', gst_rate: 'GST %', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', tcs: 'TCS', irn: 'IRN', po_number: 'PO number', buyer_gstin: 'Buyer GSTIN', supplier_gstin: 'Supplier GSTIN' };
const label = (key) => LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replaceAll('_', ' ');
const show = (key, value) => (typeof value === 'boolean' ? (value ? 'Yes' : 'No') : AMOUNTS.has(key) ? formatInr(value) : String(value));

function Level({ level }) {
  if (!level) return null;
  const [text, style] = LEVELS[level];
  return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${style}`}>{text}</span>;
}

export default function ExtractedFields({ extraction }) {
  const { header, lineItems, confidence, engine, usage, version } = extraction;
  const fields = HEADER_ORDER.filter((k) => header[k] && header[k].value !== null).map((k) => [k, header[k]]);
  const columns = LINE_COLUMNS.filter((c) => lineItems.some((item) => item[c]?.value !== null));

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">
        Extraction v{version} · {engine.text.join(' + ')} · {engine.model} · prompt {engine.promptVersion} · {(usage.durationMs / 1000).toFixed(0)} s
        {confidence.lowCount > 0 && <span className="ml-1 font-medium text-red-700">· {confidence.lowCount} low-confidence value(s) to check</span>}
      </p>
      <table className="w-full text-sm">
        <caption className="sr-only">Extracted invoice fields</caption>
        <tbody>
          {fields.map(([key, f]) => (
            <tr key={key} className="border-t border-slate-100 align-top">
              <th scope="row" className="py-1 pr-2 text-left font-normal text-slate-500">{label(key)}</th>
              <td className="break-words py-1">{show(key, f.value)}</td>
              <td className="py-1 text-right">
                <Level level={confidence.header[key]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {lineItems.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <caption className="py-1 text-left text-sm font-medium">Line items ({lineItems.length})</caption>
            <thead className="text-slate-500">
              <tr>
                {columns.map((c) => (
                  <th key={c} className="px-1 text-left font-normal">{label(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lineItems.map((item, i) => (
                <tr key={i} className="border-t border-slate-100 align-top">
                  {columns.map((c) => (
                    <td key={c} className="px-1 py-1">
                      {item[c]?.value === null ? '—' : show(c, item[c].value)}
                      {confidence.lineItems[i]?.[c] === 'low' && <span className="ml-1"><Level level="low" /></span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
