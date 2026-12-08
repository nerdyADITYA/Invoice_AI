// Aditya: Week 4 field-level change history (who, when, old → new) and workflow actions for one invoice.
import { useEffect, useState } from 'react';
import { api } from '../services/api.js';

const ACTIONS = { 'invoice.upload': 'Uploaded', 'invoice.edit': 'Edited', 'invoice.status_change': 'Status changed' };

export default function InvoiceHistory({ invoiceId, version }) {
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    api(`/invoices/${invoiceId}/history`).then(setHistory, (e) => setError(e.message));
  }, [invoiceId, version]);

  if (error) return <p className="text-sm text-red-700">{error}</p>;
  if (!history) return <p className="text-sm text-slate-500">Loading history…</p>;

  const when = (at) => new Date(at).toLocaleString();
  return (
    <div className="space-y-4 text-sm">
      <section>
        <h2 className="mb-1 font-medium">Field changes</h2>
        {history.changes.length === 0 ? (
          <p className="text-slate-500">No fields have been changed by hand.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-left text-slate-500">
              <tr>
                <th className="py-1 font-normal">Field</th>
                <th className="font-normal">Old → new</th>
                <th className="font-normal">By</th>
                <th className="font-normal">When</th>
              </tr>
            </thead>
            <tbody>
              {history.changes.map((c, i) => (
                <tr key={i} className="border-t border-slate-100 align-top">
                  <td className="py-1 pr-2">{c.field}</td>
                  <td className="pr-2">
                    <span className="text-slate-500 line-through">{c.oldValue ?? '—'}</span> → {c.newValue ?? '—'}
                  </td>
                  <td className="pr-2">{c.by ?? 'System'}</td>
                  <td className="whitespace-nowrap">{when(c.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2 className="mb-1 font-medium">Actions</h2>
        <ul className="space-y-1 text-xs">
          {history.actions.map((a, i) => (
            <li key={i}>
              <span className="text-slate-500">{when(a.at)}</span> · {a.by} · {ACTIONS[a.action] ?? a.action}
              {a.action === 'invoice.status_change' && ` (${a.details.from} → ${a.details.to})`}
              {a.action === 'invoice.edit' && a.details && ` (${a.details.changed?.length ?? 0} change(s); ${a.details.failed} failed check(s))`}
              {a.details?.error && <span className="text-red-700"> — {a.details.error}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
