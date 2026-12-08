// Aditya: Week 6 dashboard (was a Week 1 welcome card) — work waiting per status, this month's uploads and
// value, typical reading time, invoices waiting on someone (click to open) and top vendors by value.
import { useEffect, useState } from 'react';
import StatusBadge from '../../components/StatusBadge.jsx';
import { api } from '../../services/api.js';
import { formatInr } from '../../utils/format.js';

const ROLE_LABELS = { company_admin: 'Company Admin', accountant: 'Accountant', approver: 'Approver', viewer: 'Viewer' };
// Pipeline order and colours (indigo deepens as an invoice moves along; marigold marks work for a person).
const STAGES = [
  ['needs_review', 'Needs review', 'bg-marigold-400'],
  ['pending_approval', 'Pending approval', 'bg-indigo-400'],
  ['approved', 'Ready to export', 'bg-indigo-600'],
  ['exported', 'Exported', 'bg-indigo-800'],
];
const mmss = (ms) => `${Math.floor(ms / 60000)}m ${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s`;

export default function DashboardPage({ me, company, onOpenInvoice }) {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (company) api('/invoices/summary').then(setSummary, (e) => setError(e.message));
  }, [company]);

  if (!company) return <p className="card text-slate-600">You don’t have access to any company yet. Ask your company admin.</p>;
  const s = summary?.byStatus;
  const inPipeline = s ? STAGES.reduce((n, [key]) => n + s[key], 0) : 0;
  const reading = s ? s.queued + s.processing : 0;
  const topValue = summary?.topVendors[0]?.value || 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-sm text-slate-600">
            {company.name} · {ROLE_LABELS[company.role]}
            {company.gstin && ` · GSTIN ${company.gstin}`}
          </p>
          <h1 className="text-3xl font-bold text-indigo-900">Welcome, {me.user.name}</h1>
        </div>
        {reading > 0 && <p className="rounded-full bg-indigo-100 px-4 py-1.5 text-sm text-indigo-800">{reading} invoice{reading > 1 ? 's' : ''} being read now</p>}
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {!summary && !error && <p className="text-sm text-slate-500">Loading…</p>}

      {summary && (
        <>
          <section aria-label="Invoices by stage" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {STAGES.map(([key, label, colour]) => (
              <div key={key} className="card p-5">
                <p className="flex items-center gap-2 text-sm text-slate-600">
                  <span className={`size-2.5 rounded-full ${colour}`} aria-hidden="true" />
                  {label}
                </p>
                <p className="mt-2 font-display text-4xl font-bold text-indigo-900">{s[key]}</p>
              </div>
            ))}
          </section>

          {inPipeline > 0 && (
            <div className="flex h-3 overflow-hidden rounded-full bg-indigo-100" role="img" aria-label={STAGES.map(([key, label]) => `${label} ${s[key]}`).join(', ')}>
              {STAGES.map(([key, , colour]) => s[key] > 0 && <div key={key} className={colour} style={{ width: `${(s[key] / inPipeline) * 100}%` }} />)}
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <section aria-label="This month" className="card space-y-4">
              <h2 className="text-lg font-bold">This month</h2>
              <div>
                <p className="text-sm text-slate-600">Invoices uploaded</p>
                <p className="font-display text-3xl font-bold">{summary.thisMonth.invoices}</p>
              </div>
              <div>
                <p className="text-sm text-slate-600">Their total value</p>
                <p className="font-display text-3xl font-bold">{formatInr(summary.thisMonth.value)}</p>
              </div>
              <div>
                <p className="text-sm text-slate-600">Typical reading time</p>
                <p className="font-display text-3xl font-bold">{summary.typicalProcessingMs ? mmss(summary.typicalProcessingMs) : '—'}</p>
                <p className="text-xs text-slate-500">Average of the last 10 invoices read</p>
              </div>
              {s.processing_failed > 0 && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{s.processing_failed} invoice(s) could not be read; retry them from Invoices.</p>}
            </section>

            <section aria-label="Waiting on someone" className="card lg:col-span-2">
              <h2 className="mb-3 text-lg font-bold">Waiting on someone</h2>
              {summary.waiting.length === 0 ? (
                <p className="text-sm text-slate-500">Nothing is waiting for review or approval.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {summary.waiting.map((inv) => (
                    <li key={inv.id}>
                      <button className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-2 py-3 text-left hover:bg-indigo-50" onClick={() => onOpenInvoice(inv.id)}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{inv.supplierName ?? inv.document.name}</span>
                          <span className="block truncate text-xs text-slate-500">{inv.invoiceNumber ?? 'No invoice number yet'}</span>
                        </span>
                        <span className="tabular-nums">{inv.grandTotal === null ? '—' : formatInr(inv.grandTotal)}</span>
                        <StatusBadge status={inv.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section aria-label="Top vendors" className="card">
            <h2 className="mb-3 text-lg font-bold">Top vendors by value</h2>
            {summary.topVendors.length === 0 ? (
              <p className="text-sm text-slate-500">No invoice totals yet.</p>
            ) : (
              <ul className="space-y-3">
                {summary.topVendors.map((v) => (
                  <li key={v.name} className="grid grid-cols-[minmax(0,14rem)_1fr_auto] items-center gap-4 text-sm">
                    <span className="truncate font-medium">{v.name}</span>
                    <span className="h-2.5 overflow-hidden rounded-full bg-indigo-100" aria-hidden="true">
                      <span className="block h-full rounded-full bg-indigo-700" style={{ width: `${(v.value / topValue) * 100}%` }} />
                    </span>
                    <span className="text-right tabular-nums">
                      {formatInr(v.value)} <span className="text-slate-500">· {v.invoices} inv.</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
