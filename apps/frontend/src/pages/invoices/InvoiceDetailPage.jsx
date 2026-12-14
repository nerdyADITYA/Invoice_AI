// Aditya: invoice detail and review screen (plan module 6): the original document on the left with field
// highlighting and the trail under it, the editable review form on the right. Sandbox conversion: the
// invoice, its file and its workflow live in the tab's sandbox store; the visitor plays every role.
import { lazy, Suspense, useEffect, useState } from 'react';
// Aditya: approval trail shown under the document (demo theme).
import ApprovalTimeline from '../../components/ApprovalTimeline.jsx';
import InfoPill from '../../components/InfoPill.jsx';
import ReviewPanel from '../../components/ReviewPanel.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { api } from '../../services/api.js';

// pdf.js is large, so it loads only when an invoice is opened.
const DocumentViewer = lazy(() => import('../../components/DocumentViewer.jsx'));

export default function InvoiceDetailPage({ sandbox, id, onBack }) {
  const invoice = sandbox.invoices.find((i) => i.id === id);
  const [error, setError] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [dirty, setDirty] = useState(false);

  const back = () => (!dirty || window.confirm('Discard unsaved changes?')) && onBack();

  async function retry() {
    setError(null);
    try {
      await sandbox.retry(id);
    } catch (err) {
      setError(err.message);
    }
  }

  const editable = invoice.status === 'needs_review' && !invoice.exportedAt;
  // Typical reading time: this visit's own reads, else the measured median on CPU (~55 seconds with qwen2.5:3b).
  const reads = sandbox.invoices.filter((i) => i.readMs).map((i) => i.readMs);
  const typicalMs = reads.length ? reads.reduce((a, b) => a + b, 0) / reads.length : 55_000;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={back}>
          ← Invoices
        </button>
        {/* Aditya: larger display heading for the invoice, per the demo theme. */}
        <h1 className="break-all text-2xl font-bold">{invoice.values?.invoice_number ?? invoice.name}</h1>
        <StatusBadge status={invoice.exportedAt ? 'exported' : invoice.status} />
        <span className="text-xs text-slate-500">{invoice.name}</span>
        <span className="ml-auto" />
        <InfoPill tone="indigo">Click any field on the right to highlight it on the document</InfoPill>
        {invoice.status === 'processing_failed' && (
          <button className="btn" onClick={retry}>
            Try again
          </button>
        )}
      </div>
      <WorkflowNote invoice={invoice} />
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {invoice.status === 'processing_failed' && invoice.lastError && <p className="text-sm text-red-700">{invoice.lastError}</p>}
      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        {/* Aditya: indigo-tinted tray behind the document so the paper stands out from the review panel; trail underneath. */}
        <section className="card flex h-[80vh] flex-col overflow-hidden bg-indigo-100 p-0" aria-label="Original document">
          <div className="min-h-0 flex-1">
            <Suspense fallback={<p className="p-4 text-sm text-slate-500">Loading viewer…</p>}>
              <DocumentViewer blob={invoice.blob} mimeType={invoice.mimeType} name={invoice.name} highlight={highlight} />
            </Suspense>
          </div>
          <ApprovalTimeline invoice={invoice} />
        </section>
        <section className="card h-[80vh] overflow-y-auto pt-0">
          {invoice.status === 'processing' ? (
            <ProcessingProgress invoice={invoice} typicalMs={typicalMs} />
          ) : !invoice.extraction ? (
            <p className="pt-4 text-sm text-slate-500">Nothing was read. Try again, or check the file.</p>
          ) : (
            <ReviewPanel invoice={invoice} editable={editable} onSave={(fields, lineItems) => sandbox.save(id, fields, lineItems)} onHighlight={setHighlight} onDirtyChange={setDirty} />
          )}
        </section>
      </div>
    </div>
  );
}

// Aditya: estimated progress while the document is read. The model gives no real progress, so the bar is
// elapsed time against the typical duration, held at 95% until the result arrives. It also says when other
// invoices are queued, since the model reads one at a time.
function ProcessingProgress({ invoice, typicalMs }) {
  const [now, setNow] = useState(Date.now());
  const [queue, setQueue] = useState(null);
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      api('/sandbox/status').then(setQueue, () => {});
    };
    tick();
    const timer = setInterval(tick, 3000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, now - new Date(invoice.startedAt).getTime());
  const percent = Math.min(95, Math.round((elapsed / typicalMs) * 100));
  const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  return (
    <div className="space-y-3 pt-4 text-sm text-slate-500">
      <p>Reading the document…</p>
      <div className="h-2 overflow-hidden rounded bg-slate-200" role="progressbar" aria-label="Estimated progress" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-indigo-600 transition-all duration-1000" style={{ width: `${percent}%` }} />
      </div>
      <p>
        {mmss(elapsed)} elapsed{elapsed > typicalMs ? ' · taking longer than usual' : ` · usually about ${mmss(typicalMs)}`}
      </p>
      <InfoPill tone="indigo">Scanned PDFs and photos run local OCR + AI on your CPU; digital PDFs finish in under 1 second.</InfoPill>
      {queue?.waiting > 0 && <p className="text-indigo-800">The sandbox is busy: {queue.waiting} invoice(s) are queued, so yours may wait its turn.</p>}
    </div>
  );
}

function WorkflowNote({ invoice }) {
  const when = (at) => new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  if (invoice.exportedAt) {
    return <p className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-900">Exported to Excel on {when(invoice.exportedAt)}.</p>;
  }
  return null;
}
