// Aditya: Week 5 — Excel export (plan module 8A). Exports the approved invoices not exported yet (optionally
// by invoice date) as one batch; every earlier batch can be downloaded again with the same contents.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../services/api.js';

const when = (at) => new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

async function download(batch) {
  const blob = await api(`/exports/${batch.id}/file`, { as: 'blob' });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: `invoices-${batch.at.slice(0, 10)}-${batch.id.slice(-6)}.xlsx` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ExportsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/exports').then(setData, (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  async function run(action) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err.data?.details?.[0]?.message ?? err.message);
    } finally {
      setBusy(false);
    }
  }

  async function exportNow(e) {
    e.preventDefault();
    const body = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v));
    await run(async () => {
      const { id } = await api('/exports', { method: 'POST', body });
      const list = await api('/exports');
      setData(list);
      await download(list.batches.find((b) => b.id === id));
    });
  }

  return (
    <div className="space-y-6">
      <form onSubmit={exportNow} className="card space-y-3">
        <h1 className="text-xl font-semibold">Export to Excel</h1>
        <p className="text-sm text-slate-600">
          Creates one Excel file with an <b>Invoices</b> sheet and a <b>Line items</b> sheet, containing approved invoices that have not been exported yet.
          {data && ` ${data.pendingInvoices} approved invoice(s) are waiting.`} Exported invoices can no longer be revised here.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            Invoice date from
            <input type="date" name="from" className="input mt-1 block" />
          </label>
          <label className="text-sm">
            to
            <input type="date" name="to" className="input mt-1 block" />
          </label>
          <button className="btn" disabled={busy || data?.pendingInvoices === 0}>
            {busy ? 'Exporting…' : 'Export and download'}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </form>

      <section className="card">
        <h2 className="mb-3 text-lg font-semibold">Earlier exports</h2>
        {!data?.batches.length ? (
          <p className="text-sm text-slate-500">No exports yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Exported</th>
                <th>By</th>
                <th>Invoices</th>
                <th>Invoice dates</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.batches.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="py-2">{when(b.at)}</td>
                  <td>{b.by}</td>
                  <td>{b.invoiceCount}</td>
                  <td>{b.filters?.from || b.filters?.to ? `${b.filters.from ?? '…'} to ${b.filters.to ?? '…'}` : 'All'}</td>
                  <td className="text-right">
                    <button className="btn-secondary" disabled={busy} onClick={() => run(() => download(b))}>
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
