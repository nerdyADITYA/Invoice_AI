// Aditya: invoice intake screen — drag-and-drop or pick files (each uploaded separately so every file gets
// its own result), list with status filter, auto-refresh while anything is processing.
import { useCallback, useEffect, useRef, useState } from 'react';
import StatusBadge, { STATUS_LABELS } from '../../components/StatusBadge.jsx';
import { api } from '../../services/api.js';
import { formatInr } from '../../utils/format.js';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
const MAX_MB = 20;

export default function InvoicesPage({ canUpload, onOpen }) {
  const [data, setData] = useState({ invoices: [], total: 0 });
  const [status, setStatus] = useState('');
  const [results, setResults] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  const load = useCallback(
    () => api(`/invoices${status ? `?status=${status}` : ''}`).then(setData, (e) => setError(e.message)),
    [status],
  );
  useEffect(() => {
    load();
  }, [load]);

  // Poll only while something is still in the pipeline.
  const busy = data.invoices.some((i) => i.status === 'queued' || i.status === 'processing');
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [busy, load]);

  async function upload(files) {
    const list = [...files];
    setResults(list.map((f) => ({ name: f.name, state: 'Uploading…' })));
    for (const [i, file] of list.entries()) {
      let state;
      if (file.size > MAX_MB * 1024 * 1024) state = `Too large (max ${MAX_MB} MB)`;
      else {
        try {
          await api('/invoices/upload', { method: 'POST', file });
          state = 'Uploaded';
        } catch (err) {
          state = err.message;
        }
      }
      setResults((r) => r.map((x, j) => (j === i ? { ...x, state } : x)));
    }
    load();
  }

  return (
    <div className="space-y-6">
      {canUpload && (
        <section
          className={`card border-2 border-dashed text-center ${dragging ? 'border-indigo-400 bg-indigo-50' : 'border-slate-300'}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            upload(e.dataTransfer.files);
          }}
        >
          <p className="text-sm text-slate-600">Drag invoice files here (PDF, JPG or PNG, up to {MAX_MB} MB each), or</p>
          <button className="btn mt-3" onClick={() => inputRef.current.click()}>
            Choose files
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            aria-label="Choose invoice files"
            onChange={(e) => {
              upload(e.target.files);
              e.target.value = '';
            }}
          />
          {results.length > 0 && (
            <ul className="mx-auto mt-4 max-w-lg space-y-1 text-left text-sm" aria-live="polite">
              {results.map((r, i) => (
                <li key={i} className="flex justify-between gap-4">
                  <span className="truncate">{r.name}</span>
                  <span className={r.state === 'Uploaded' ? 'text-green-700' : r.state.endsWith('…') ? 'text-slate-500' : 'text-red-600'}>{r.state}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="card">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-xl font-semibold">Invoices ({data.total})</h1>
          <select className="input w-48" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600">
            {error}
          </p>
        )}
        {data.invoices.length === 0 ? (
          <p className="text-sm text-slate-500">No invoices yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">File</th>
                {/* Aditya: Week 3 — extracted invoice number, supplier and total; the file size column made way for them. */}
                <th>Invoice no.</th>
                <th>Supplier</th>
                <th className="pr-4 text-right">Total</th>
                <th>Uploaded</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.invoices.map((inv) => (
                <tr key={inv.id} className="border-t border-slate-100">
                  <td className="py-2">
                    <button className="text-left text-indigo-700 hover:underline" onClick={() => onOpen(inv.id)}>
                      {inv.document.name}
                    </button>
                  </td>
                  <td>{inv.invoiceNumber ?? '—'}</td>
                  <td>{inv.vendor?.name ?? inv.supplierName ?? '—'}</td>
                  <td className="pr-4 text-right tabular-nums">{inv.grandTotal === null ? '—' : formatInr(inv.grandTotal)}</td>
                  <td>{new Date(inv.createdAt).toLocaleString()}</td>
                  <td>
                    <StatusBadge status={inv.status} />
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
