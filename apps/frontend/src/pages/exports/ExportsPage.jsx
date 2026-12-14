// Aditya: Excel export (plan module 8A) — sandbox conversion: the server builds the file from the approved
// invoices this tab sends and keeps nothing; earlier exports of the visit stay downloadable from memory.
import { useState } from 'react';
import InfoPill from '../../components/InfoPill.jsx';
import { downloadBlob } from '../../services/sandbox.js';

const when = (at) => new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const fileName = (batch) => `invoices-${batch.at.slice(0, 10)}-${batch.id.slice(-6)}.xlsx`;

export default function ExportsPage({ sandbox }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pending = sandbox.invoices.filter((i) => i.values && !i.exportedAt).length;

  async function exportNow() {
    setError(null);
    setBusy(true);
    try {
      const batch = await sandbox.exportApproved();
      downloadBlob(batch.blob, fileName(batch));
    } catch (err) {
      setError(err.data?.details?.[0]?.message ?? err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="card space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-xl font-semibold">Export to Excel</h1>
          <InfoPill variant="popover" label="What’s in the workbook?">
            <p><b>Sheet 1 (Invoices):</b> one row per invoice with supplier/buyer GSTINs, dates, taxable amount, CGST/SGST/IGST, and grand total.</p>
            <p className="mt-1"><b>Sheet 2 (Line items):</b> item-level HSN/SAC, quantities, rates, and taxes linked by invoice number.</p>
          </InfoPill>
        </div>
        <p className="text-sm text-slate-600">
          Creates one Excel file with an <b>Invoices</b> sheet and a <b>Line items</b> sheet, containing extracted invoices that have not been exported yet. {pending} invoice(s) are
          ready to export.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn" onClick={exportNow} disabled={busy || pending === 0}>
            {busy ? 'Exporting…' : 'Export and download'}
          </button>
          <InfoPill tone="indigo">Amounts are real numbers &amp; dates are formatted for PivotTables</InfoPill>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </section>

      <section className="card">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Earlier exports in this sandbox</h2>
          <InfoPill tone="marigold">Download again anytime before refreshing this tab</InfoPill>
        </div>
        {sandbox.exports.length === 0 ? (
          <p className="text-sm text-slate-500">No exports yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Exported</th>
                <th>Invoices</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sandbox.exports.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="py-2">{when(b.at)}</td>
                  <td>{b.count}</td>
                  <td className="text-right">
                    <button className="btn-secondary" onClick={() => downloadBlob(b.blob, fileName(b))}>
                      Download
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
