// Aditya: invoice detail and review screen (plan module 6). Week 4: the original document on the left with
// field highlighting, the editable review form (or history) on the right; retry for failed processing and
// re-extract for invoices in review.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import InvoiceHistory from '../../components/InvoiceHistory.jsx';
import ReviewPanel from '../../components/ReviewPanel.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { api } from '../../services/api.js';

// pdf.js is large, so it loads only when an invoice is opened.
const DocumentViewer = lazy(() => import('../../components/DocumentViewer.jsx'));

export default function InvoiceDetailPage({ id, canUpload, onBack }) {
  const [invoice, setInvoice] = useState(null);
  const [docBlob, setDocBlob] = useState(null);
  const [error, setError] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [tab, setTab] = useState('review');
  const [dirty, setDirty] = useState(false);

  const load = useCallback(() => api(`/invoices/${id}`).then(setInvoice, (e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  // The document needs the auth header, so it is fetched as a blob.
  useEffect(() => {
    api(`/invoices/${id}/document`, { as: 'blob' }).then(setDocBlob, (e) => setError(e.message));
  }, [id]);

  const pending = invoice && (invoice.status === 'queued' || invoice.status === 'processing');
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [pending, load]);

  // Unsaved edits are not lost silently: closing the tab or going back asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const back = () => (!dirty || window.confirm('Discard unsaved changes?')) && onBack();

  async function action(path, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError(null);
    try {
      await api(`/invoices/${id}/${path}`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  const editable = canUpload && invoice?.status === 'needs_review';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={back}>
          ← Invoices
        </button>
        {invoice && (
          <>
            <h1 className="break-all text-lg font-semibold">{invoice.invoiceNumber ?? invoice.document.name}</h1>
            <StatusBadge status={invoice.status} />
            <span className="text-xs text-slate-500">{invoice.document.name}</span>
          </>
        )}
        <span className="ml-auto" />
        {canUpload && invoice?.status === 'processing_failed' && (
          <button className="btn" onClick={() => action('retry')}>
            Retry processing
          </button>
        )}
        {editable && (
          <button className="btn-secondary" onClick={() => action('reprocess', 'Read the document again? The new extraction replaces the current values; your edits stay in the history.')}>
            Re-extract
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {invoice?.lastError && <p className="text-sm text-red-700">Last error: {invoice.lastError}</p>}
      {invoice && (
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <section className="card h-[80vh] overflow-hidden p-0" aria-label="Original document">
            <Suspense fallback={<p className="p-4 text-sm text-slate-500">Loading viewer…</p>}>
              <DocumentViewer blob={docBlob} mimeType={invoice.document.mimeType} name={invoice.document.name} highlight={highlight} />
            </Suspense>
          </section>
          <section className="card h-[80vh] overflow-y-auto pt-0">
            <div role="tablist" className="sticky top-0 z-20 flex gap-4 border-b border-slate-200 bg-white pt-3 text-sm">
              {['review', 'history'].map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} className={`pb-2 ${tab === t ? 'border-b-2 border-indigo-600 font-medium' : 'text-slate-500'}`} onClick={() => setTab(t)}>
                  {t === 'review' ? 'Review' : 'History'}
                </button>
              ))}
            </div>
            {tab === 'history' ? (
              <div className="pt-3">
                <InvoiceHistory invoiceId={id} version={invoice.rowVersion} />
              </div>
            ) : pending ? (
              <ProcessingProgress invoice={invoice} />
            ) : invoice.status === 'processing_failed' && !invoice.extraction ? (
              <p className="pt-3 text-sm text-slate-500">Nothing was extracted. Retry processing, or check the file.</p>
            ) : (
              <ReviewPanel invoice={invoice} editable={editable} onSaved={setInvoice} onHighlight={setHighlight} onDirtyChange={setDirty} />
            )}
          </section>
        </div>
      )}
    </div>
  );
}

// Aditya: estimated progress while the document is read. The model gives no real progress, so the bar is
// elapsed time against this company's typical duration, held at 95% until the result arrives.
function ProcessingProgress({ invoice }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (invoice.status === 'queued') {
    return <p className="pt-3 text-sm text-slate-500">Waiting in the queue… it starts when the invoices ahead of it are done.</p>;
  }
  // updatedAt is set when the status changed to processing.
  const elapsed = Math.max(0, now - new Date(invoice.updatedAt).getTime());
  const typical = invoice.typicalProcessingMs;
  const percent = typical ? Math.min(95, Math.round((elapsed / typical) * 100)) : null;
  const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  return (
    <div className="space-y-2 pt-3 text-sm text-slate-500">
      <p>Reading the document…</p>
      {percent !== null && (
        <div className="h-2 overflow-hidden rounded bg-slate-200" role="progressbar" aria-label="Estimated progress" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-indigo-600 transition-all duration-1000" style={{ width: `${percent}%` }} />
        </div>
      )}
      <p>
        {mmss(elapsed)} elapsed
        {typical ? (elapsed > typical ? ' · taking longer than usual' : ` · usually about ${mmss(typical)}`) : ' · this can take a few minutes'}
      </p>
    </div>
  );
}
