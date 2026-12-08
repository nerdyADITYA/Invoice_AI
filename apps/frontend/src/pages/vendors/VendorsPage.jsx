// Aditya: vendor master screen — search/filter, add and edit, deactivate, and spreadsheet import
// (preview first, then save the valid rows; invalid rows can be downloaded as an error report).
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api.js';

const FIELDS = [
  ['name', 'Name', true],
  ['code', 'Vendor code'],
  ['gstin', 'GSTIN'],
  ['contactPerson', 'Contact person'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['purchaseLedger', 'Purchase ledger'],
  ['paymentTerms', 'Payment terms'],
  ['address', 'Address'],
];
const TEMPLATE_HEADERS = ['Name', 'Code', 'GSTIN', 'Address', 'Contact Person', 'Email', 'Phone', 'Purchase Ledger', 'Payment Terms'];

// Quote for CSV, and neutralise leading = + - @ so spreadsheet apps don't run cell contents as formulas.
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function downloadCsv(name, rows) {
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

function VendorForm({ vendor, onSaved, onCancel }) {
  const [error, setError] = useState(null);
  async function submit(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setError(null);
    try {
      if (vendor) await api(`/vendors/${vendor.id}`, { method: 'PATCH', body: { ...body, status: vendor.status } });
      else await api('/vendors', { method: 'POST', body });
      onSaved();
    } catch (err) {
      setError(err.data?.details?.map((d) => `${d.path}: ${d.message}`).join(', ') || err.message);
    }
  }
  return (
    <form onSubmit={submit} className="card grid gap-3 sm:grid-cols-2">
      <h2 className="text-lg font-semibold sm:col-span-2">{vendor ? `Edit ${vendor.name}` : 'Add vendor'}</h2>
      {FIELDS.map(([key, label, required]) => (
        <label key={key} className={`space-y-1 text-sm ${key === 'address' ? 'sm:col-span-2' : ''}`}>
          <span>
            {label}
            {required && ' *'}
          </span>
          <input name={key} defaultValue={vendor?.[key] ?? ''} required={required} className={`input ${key === 'gstin' ? 'uppercase' : ''}`} />
        </label>
      ))}
      {error && (
        <p role="alert" className="text-sm text-red-600 sm:col-span-2">
          {error}
        </p>
      )}
      <div className="flex gap-2 sm:col-span-2">
        <button className="btn">Save</button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ImportPanel({ onDone }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);

  async function send(f, commit) {
    setError(null);
    try {
      const result = await api(`/vendors/import?commit=${commit}`, { method: 'POST', file: f });
      if (commit) {
        setPreview(null);
        setFile(null);
        onDone(`${result.imported} vendor(s) imported${result.invalid ? `, ${result.invalid} skipped` : ''}.`);
      } else setPreview(result);
    } catch (err) {
      setError(err.message);
    }
  }

  const bad = preview?.rows.filter((r) => r.errors.length) ?? [];
  return (
    <section className="card space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold">Import from Excel or CSV</h2>
        <button className="btn-secondary" onClick={() => downloadCsv('vendor-template.csv', [TEMPLATE_HEADERS])}>
          Download template
        </button>
        <button className="btn-secondary" onClick={() => inputRef.current.click()}>
          Choose file
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.csv"
          className="hidden"
          aria-label="Choose vendor file"
          onChange={(e) => {
            const f = e.target.files[0];
            e.target.value = '';
            if (f) {
              setFile(f);
              send(f, false);
            }
          }}
        />
      </div>
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      {preview && (
        <>
          <p>
            {file.name}: <strong>{preview.valid}</strong> ready to import, <strong>{preview.invalid}</strong> with errors.
          </p>
          {bad.length > 0 && (
            <div className="max-h-64 overflow-auto rounded border border-slate-200">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-2 py-1">Row</th>
                    <th>Name</th>
                    <th>Problems</th>
                  </tr>
                </thead>
                <tbody>
                  {bad.map((r) => (
                    <tr key={r.row} className="border-t border-slate-100">
                      <td className="px-2 py-1">{r.row}</td>
                      <td>{r.data.name || '—'}</td>
                      <td className="text-red-700">{r.errors.join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2">
            <button className="btn" disabled={!preview.valid} onClick={() => send(file, true)}>
              Import {preview.valid} vendor(s)
            </button>
            {bad.length > 0 && (
              <button className="btn-secondary" onClick={() => downloadCsv('vendor-import-errors.csv', [['Row', 'Name', 'Problems'], ...bad.map((r) => [r.row, r.data.name, r.errors.join('; ')])])}>
                Download error report
              </button>
            )}
            <button className="btn-secondary" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export default function VendorsPage({ canManage }) {
  const [data, setData] = useState({ vendors: [], total: 0 });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('active');
  const [editing, setEditing] = useState(undefined); // undefined = closed, null = new, object = edit
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => {
    const params = new URLSearchParams({ ...(q && { q }), ...(status && { status }) });
    return api(`/vendors?${params}`).then(setData, (e) => setError(e.message));
  }, [q, status]);
  useEffect(() => {
    const timer = setTimeout(load, 250); // debounce typing in the search box
    return () => clearTimeout(timer);
  }, [load]);

  async function toggle(v) {
    setError(null);
    try {
      await api(`/vendors/${v.id}`, { method: 'PATCH', body: { ...v, status: v.status === 'active' ? 'inactive' : 'active' } });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      {canManage && editing !== undefined && (
        <VendorForm
          key={editing?.id ?? 'new'}
          vendor={editing}
          onCancel={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            load();
          }}
        />
      )}
      {canManage && (
        <ImportPanel
          onDone={(msg) => {
            setMessage(msg);
            load();
          }}
        />
      )}
      <section className="card">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h1 className="mr-auto text-xl font-semibold">Vendors ({data.total})</h1>
          <input className="input w-56" placeholder="Search name, code or GSTIN" aria-label="Search vendors" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input w-36" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="">All</option>
          </select>
          {canManage && (
            <button className="btn" onClick={() => setEditing(null)}>
              Add vendor
            </button>
          )}
        </div>
        {message && (
          <p role="status" className="mb-3 text-sm text-green-700">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600">
            {error}
          </p>
        )}
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Name</th>
              <th>Code</th>
              <th>GSTIN</th>
              <th>Contact</th>
              {canManage && <th />}
            </tr>
          </thead>
          <tbody>
            {data.vendors.map((v) => (
              <tr key={v.id} className="border-t border-slate-100">
                <td className="py-2">{v.name}</td>
                <td>{v.code ?? '—'}</td>
                <td>{v.gstin ?? '—'}</td>
                <td>{[v.contactPerson, v.phone, v.email].filter(Boolean).join(' · ') || '—'}</td>
                {canManage && (
                  <td className="space-x-2 text-right">
                    <button className="btn-secondary" onClick={() => setEditing(v)}>
                      Edit
                    </button>
                    <button className="btn-secondary" onClick={() => toggle(v)}>
                      {v.status === 'active' ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {data.total > data.vendors.length && <p className="mt-3 text-sm text-slate-500">Showing the first {data.vendors.length}. Refine the search to find others.</p>}
      </section>
    </div>
  );
}
