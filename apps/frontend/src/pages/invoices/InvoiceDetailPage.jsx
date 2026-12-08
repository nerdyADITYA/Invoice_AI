// Aditya: invoice detail — the original document beside its status, with retry for failed processing.
// Week 3 adds the extracted fields to the right-hand panel; the editable review form comes in Week 4.
import { useCallback, useEffect, useState } from 'react';
import ExtractedFields from '../../components/ExtractedFields.jsx';
import StatusBadge from '../../components/StatusBadge.jsx';
import { api } from '../../services/api.js';

export default function InvoiceDetailPage({ id, canUpload, onBack }) {
  const [invoice, setInvoice] = useState(null);
  const [docUrl, setDocUrl] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => api(`/invoices/${id}`).then(setInvoice, (e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  // The document needs the auth header, so fetch it as a blob and show it from an object URL.
  useEffect(() => {
    let url;
    api(`/invoices/${id}/document`, { as: 'blob' }).then(
      (blob) => setDocUrl((url = URL.createObjectURL(blob))),
      (e) => setError(e.message),
    );
    return () => url && URL.revokeObjectURL(url);
  }, [id]);

  const pending = invoice && (invoice.status === 'queued' || invoice.status === 'processing');
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [pending, load]);

  async function retry() {
    setError(null);
    try {
      await api(`/invoices/${id}/retry`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-4">
      <button className="btn-secondary" onClick={onBack}>
        ← Invoices
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {invoice && (
        <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
          <section className="card h-[75vh] p-2">
            {!docUrl ? (
              <p className="p-4 text-sm text-slate-500">Loading document…</p>
            ) : invoice.document.mimeType === 'application/pdf' ? (
              <iframe title={`Original document: ${invoice.document.name}`} src={docUrl} className="h-full w-full rounded" />
            ) : (
              <img src={docUrl} alt={`Original document: ${invoice.document.name}`} className="h-full w-full object-contain" />
            )}
          </section>
          <section className="card space-y-3 text-sm">
            <h1 className="break-all text-lg font-semibold">{invoice.document.name}</h1>
            <p>
              <StatusBadge status={invoice.status} />
            </p>
            {invoice.lastError && <p className="text-red-700">Last error: {invoice.lastError}</p>}
            <dl className="grid grid-cols-[7rem_1fr] gap-y-1">
              <dt className="text-slate-500">Vendor</dt>
              <dd>{invoice.vendor?.name ?? 'Not matched yet'}</dd>
              <dt className="text-slate-500">Uploaded</dt>
              <dd>{new Date(invoice.createdAt).toLocaleString()}</dd>
            </dl>
            {canUpload && invoice.status === 'processing_failed' && (
              <button className="btn" onClick={retry}>
                Retry processing
              </button>
            )}
            {/* Aditya: Week 3 — what the AI read from the document, with confidence per value. */}
            {invoice.extraction ? (
              <ExtractedFields extraction={invoice.extraction} />
            ) : (
              pending && <p className="text-slate-500">Reading the document… this can take a few minutes.</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
