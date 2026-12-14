// Aditya: Week 6 dashboard — sandbox conversion: worked out in the browser from this visit's invoices (no
// server summary any more): work per stage, uploads and value, typical reading time, invoices waiting on
// someone (click to open) and top suppliers by value. Empty sandbox → a short welcome with a way in.
import InfoPill from '../../components/InfoPill.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { formatInr } from '../../utils/format.js';

// Pipeline order and colours (indigo deepens as an invoice moves along; marigold marks work for a person).
const STAGES = [
  ['needs_review', 'Ready to review & export', 'bg-marigold-400'],
  ['exported', 'Exported', 'bg-indigo-800'],
];
const mmss = (ms) => `${Math.floor(ms / 60000)}m ${String(Math.round(ms / 1000) % 60).padStart(2, '0')}s`;

function summarise(invoices) {
  const stage = (i) => (i.exportedAt ? 'exported' : i.status);
  const byStatus = Object.fromEntries(['processing', 'processing_failed', ...STAGES.map(([k]) => k)].map((k) => [k, invoices.filter((i) => stage(i) === k).length]));
  const read = invoices.filter((i) => i.values);
  const reads = invoices.filter((i) => i.readMs).slice(0, 10);
  const vendors = new Map();
  for (const i of read) {
    if (i.values.grand_total == null) continue;
    const name = i.values.supplier_name ?? 'Unknown supplier';
    const v = vendors.get(name) ?? { name, value: 0, invoices: 0 };
    vendors.set(name, { ...v, value: v.value + i.values.grand_total, invoices: v.invoices + 1 });
  }
  return {
    byStatus,
    value: read.reduce((s, i) => s + (i.values.grand_total ?? 0), 0),
    typicalProcessingMs: reads.length ? reads.reduce((s, i) => s + i.readMs, 0) / reads.length : null,
    waiting: invoices.filter((i) => i.status === 'needs_review' && !i.exportedAt),
    topVendors: [...vendors.values()].sort((a, b) => b.value - a.value).slice(0, 5),
  };
}

export default function DashboardPage({ sandbox, onOpenInvoice, onStart }) {
  const invoices = sandbox.invoices;
  if (invoices.length === 0) {
    return (
      <section className="card mx-auto max-w-2xl space-y-4 p-8 text-center">
        <h1 className="text-3xl font-bold text-indigo-900">Welcome to the Invoice AI sandbox</h1>
        <p className="text-slate-600">
          Upload a GST invoice (PDF or photo) or open one of our made-up sample invoices. The AI reads it, checks the GSTINs, taxes and totals, and you can review and export it to
          Excel.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <InfoPill tone="indigo">1. Upload PDF / photo or pick a sample</InfoPill>
          <InfoPill tone="marigold">2. Review &amp; fix flagged checks</InfoPill>
          <InfoPill tone="indigo">3. Export clean Excel workbook</InfoPill>
        </div>
        <p className="text-sm text-slate-500">Nothing is stored: your files stay in this browser tab and are gone when you refresh or clear the sandbox.</p>
        <button className="btn" onClick={onStart}>
          Upload or try a sample
        </button>
      </section>
    );
  }

  const summary = summarise(invoices);
  const s = summary.byStatus;
  const inPipeline = STAGES.reduce((n, [key]) => n + s[key], 0);
  const topValue = summary.topVendors[0]?.value || 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-sm text-slate-600">This sandbox · {invoices.length} invoice(s)</p>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-bold text-indigo-900">Dashboard</h1>
            <InfoPill variant="popover" label="How this dashboard works">
              <p className="font-semibold text-indigo-900">Live sandbox summary</p>
              <p className="mt-1">Counts, totals, and top suppliers update automatically from the invoices in this tab. Click any invoice under <b>Waiting on someone</b> to inspect or edit it.</p>
            </InfoPill>
          </div>
        </div>
        {s.processing > 0 && <p className="rounded-full bg-indigo-100 px-4 py-1.5 text-sm text-indigo-800">{s.processing} invoice{s.processing > 1 ? 's' : ''} being read now</p>}
      </div>

      <section aria-label="Invoices by stage" className="grid grid-cols-2 gap-4">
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
        <section aria-label="This sandbox" className="card space-y-4">
          <h2 className="text-lg font-bold">This sandbox</h2>
          <div>
            <p className="text-sm text-slate-600">Invoices added</p>
            <p className="font-display text-3xl font-bold">{invoices.length}</p>
          </div>
          <div>
            <p className="text-sm text-slate-600">Their total value</p>
            <p className="font-display text-3xl font-bold">{formatInr(summary.value)}</p>
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-slate-600">Typical reading time</p>
              <InfoPill variant="popover" label="Why times vary">
                <p><b>Digital PDFs</b> use a deterministic fast-path and finish in under 1 second. <b>Scanned PDFs &amp; phone photos</b> run local Tesseract OCR + local AI, which takes longer on CPU.</p>
              </InfoPill>
            </div>
            <p className="font-display text-3xl font-bold">{summary.typicalProcessingMs ? mmss(summary.typicalProcessingMs) : '—'}</p>
            <p className="text-xs text-slate-500">Average of the last 10 invoices read</p>
          </div>
          {s.processing_failed > 0 && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{s.processing_failed} invoice(s) could not be read; try them again from Invoices.</p>}
        </section>

        <section aria-label="Waiting on someone" className="card lg:col-span-2">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">Waiting on someone</h2>
            <InfoPill tone="marigold">Click any row to open side-by-side review</InfoPill>
          </div>
          {summary.waiting.length === 0 ? (
            <p className="text-sm text-slate-500">Nothing is waiting for review.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {summary.waiting.map((inv) => (
                <li key={inv.id}>
                  <button className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-2 py-3 text-left hover:bg-indigo-50" onClick={() => onOpenInvoice(inv.id)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{inv.values.supplier_name ?? inv.name}</span>
                      <span className="block truncate text-xs text-slate-500">{inv.values.invoice_number ?? 'No invoice number yet'}</span>
                    </span>
                    <span className="tabular-nums">{inv.values.grand_total == null ? '—' : formatInr(inv.values.grand_total)}</span>
                    <StatusBadge status={inv.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section aria-label="Top suppliers" className="card">
        <h2 className="mb-3 text-lg font-bold">Top suppliers by value</h2>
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
    </div>
  );
}
