// Aditya: invoice intake screen — sandbox conversion: files are read one after another (the sandbox allows one
// in flight per visitor) and kept only in this tab; sample invoices with fictional companies can be opened
// instantly (saved AI result) or read live. The list is this visit's invoices.
import { useEffect, useRef, useState } from 'react';
import InfoPill from '../../components/InfoPill.jsx';
import StatusBadge, { STATUS_LABELS } from '../../components/StatusBadge.jsx';
import { formatInr } from '../../utils/format.js';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
const MAX_MB = 20;

export default function InvoicesPage({ sandbox, onOpen }) {
  const [status, setStatus] = useState('');
  const [waiting, setWaiting] = useState(0);
  const [notice, setNotice] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [samples, setSamples] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => {
    fetch('/samples/index.json')
      .then((r) => r.json())
      .then(setSamples, () => setSamples([]));
  }, []);

  async function upload(files) {
    setNotice(null);
    const list = [...files];
    const tooBig = list.filter((f) => f.size > MAX_MB * 1024 * 1024);
    if (tooBig.length) setNotice(`${tooBig.map((f) => f.name).join(', ')}: too large (max ${MAX_MB} MB)`);
    const ok = list.filter((f) => !tooBig.includes(f));
    setWaiting((n) => n + ok.length);
    for (const file of ok) {
      setWaiting((n) => n - 1);
      await sandbox.upload(file);
    }
  }

  async function openSample(sample, live) {
    setNotice(null);
    try {
      const id = await sandbox.addSample(sample, { live });
      if (!live) onOpen(id);
    } catch (err) {
      setNotice(`Could not open the sample: ${err.message}`);
    }
  }

  const shown = sandbox.invoices.filter((i) => !status || i.status === status);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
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
          <h2 className="font-display text-lg font-bold text-indigo-900">Try your own invoice</h2>
          <p className="mt-1 text-sm text-slate-600">Drag PDF, JPG or PNG files here (up to {MAX_MB} MB each), or</p>
          <div className="mt-2 flex flex-wrap justify-center gap-1.5">
            <InfoPill tone="indigo">Digital PDFs: &lt; 1 s offline</InfoPill>
            <InfoPill tone="marigold">Scans &amp; photos: OCR + local AI</InfoPill>
          </div>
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
          <p className="mt-3 text-xs text-slate-500">The file is read in memory and never saved on our servers. It stays in this tab until you refresh or clear the sandbox.</p>
          {waiting > 0 && <p className="mt-2 text-sm text-indigo-800">{waiting} more file(s) waiting their turn</p>}
          {notice && (
            <p role="alert" className="mt-2 text-sm text-red-600">
              {notice}
            </p>
          )}
        </section>

        <section className="card" aria-label="Sample invoices">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-indigo-900">Or try a sample</h2>
            <InfoPill variant="popover" align="right" label="Open vs. Read live">
              <p><b>Open</b> loads a pre-read result instantly so you can explore the review screen right away.</p>
              <p className="mt-1"><b>Read live</b> sends the file through the scanner, OCR/parser, and validation engine live.</p>
            </InfoPill>
          </div>
          <p className="mt-1 text-sm text-slate-600">Made-up companies and products. Some have deliberate mistakes for the checks to catch.</p>
          {!samples ? (
            <p className="mt-3 text-sm text-slate-500">Loading samples…</p>
          ) : samples.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No samples available.</p>
          ) : (
            <ul className="mt-3 max-h-72 divide-y divide-slate-100 overflow-y-auto">
              {samples.map((s) => (
                <li key={s.file} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{s.title}</span>
                    <span className="block truncate text-xs text-slate-500">{s.note}</span>
                  </span>
                  <button className="btn-secondary text-xs" onClick={() => openSample(s, false)}>
                    Open
                  </button>
                  <button className="text-xs text-indigo-700 hover:underline" onClick={() => openSample(s, true)} title="Send the sample to the AI now (takes a couple of minutes)">
                    Read live
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold">Invoices in this sandbox ({sandbox.invoices.length})</h1>
            <InfoPill tone="marigold">Click any file name to review &amp; edit</InfoPill>
            <InfoPill variant="popover" label="Duplicate checks">
              <p>Each invoice is compared against the other invoices in this tab by <b>IRN</b>, normalized <b>invoice number + supplier + financial year</b>, and matching totals within 7 days.</p>
            </InfoPill>
          </div>
          <select className="input w-48" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {shown.length === 0 ? (
          <p className="text-sm text-slate-500">No invoices yet. Upload one or open a sample.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">File</th>
                <th>Invoice no.</th>
                <th>Supplier</th>
                <th className="pr-4 text-right">Total</th>
                <th>Added</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((inv) => (
                <tr key={inv.id} className="border-t border-slate-100">
                  <td className="py-2">
                    <button className="text-left text-indigo-700 hover:underline" onClick={() => onOpen(inv.id)}>
                      {inv.name}
                    </button>
                    {inv.sample && <span className="ml-2 rounded bg-marigold-100 px-1.5 py-0.5 text-[11px] text-marigold-800">Sample</span>}
                  </td>
                  <td>{inv.values?.invoice_number ?? '—'}</td>
                  <td>{inv.values?.supplier_name ?? '—'}</td>
                  <td className="pr-4 text-right tabular-nums">{inv.values?.grand_total == null ? '—' : formatInr(inv.values.grand_total)}</td>
                  <td>{new Date(inv.createdAt).toLocaleTimeString()}</td>
                  <td>
                    <StatusBadge status={inv.exportedAt ? 'exported' : inv.status} />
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
