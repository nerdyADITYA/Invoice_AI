// Aditya: the sandbox store — every invoice of this visit lives only in this tab's memory (file, AI result,
// edits, approval state). Nothing goes to localStorage, so a refresh or closing the tab wipes it all; the
// server keeps nothing either (see backend modules/sandbox). The workflow (submit, approve, reject, revise,
// export) is simulated here with the same rules the full product used.
import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from './api.js';

const newId = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const event = (action, detail) => ({ at: nowIso(), action, detail });

// What other invoices the duplicate checks may compare against (no file or AI output, just the keys).
const keysOf = (inv) => ({ id: inv.id, invoice_number: inv.values.invoice_number, irn: inv.values.irn, supplier_gstin: inv.values.supplier_gstin, grand_total: inv.values.grand_total, invoice_date: inv.values.invoice_date });

export function useSandbox() {
  const [invoices, setInvoices] = useState([]);
  const [exportsDone, setExportsDone] = useState([]);
  // Latest list for async steps that finish after a re-render (an upload's checks run minutes later).
  const latest = useRef(invoices);
  latest.current = invoices;

  const update = useCallback((id, change) => setInvoices((list) => list.map((inv) => (inv.id === id ? { ...inv, ...change(inv) } : inv))), []);
  const others = useCallback((id, list) => list.filter((i) => i.id !== id && i.values).map(keysOf), []);

  // An extract response (live or a sample's saved one) becomes the invoice's working copy.
  const fromResult = (result) => ({
    status: 'needs_review',
    mimeType: result.mimeType,
    extraction: result.extraction,
    values: result.fields,
    lineItems: result.lineItems,
    validation: result.validation,
    readMs: result.extraction.usage?.durationMs ?? null,
  });

  // Duplicates need the other invoices of the visit, so the checks run again once the result is in.
  const recheck = useCallback(
    async (id, fields, lineItems) => {
      const validation = await api('/sandbox/validate', { method: 'POST', body: { invoice: { fields, lineItems }, others: others(id, latest.current) } });
      update(id, () => ({ validation }));
    },
    [others, update],
  );

  const add = (base) => {
    const inv = { id: newId(), createdAt: nowIso(), revision: 1, history: [event('Uploaded')], ...base };
    setInvoices((list) => [inv, ...list]);
    return inv.id;
  };

  // Upload: the file stays in this tab; the server reads it in memory and answers with the result.
  async function upload(file) {
    const id = add({ name: file.name, blob: file, mimeType: file.type, status: 'processing', startedAt: nowIso() });
    try {
      const result = await api('/sandbox/extract', { method: 'POST', file });
      update(id, (inv) => ({ ...fromResult(result), history: [...inv.history, event('Read and checked')] }));
      await recheck(id, result.fields, result.lineItems);
    } catch (err) {
      update(id, (inv) => ({ status: 'processing_failed', lastError: err.message, history: [...inv.history, event('Reading failed', err.message)] }));
    }
    return id;
  }

  // Samples ship with the AI's saved result, so they open at once; "read live" sends the same file to the AI.
  async function addSample(sample, { live = false } = {}) {
    const blob = await fetch(`/samples/${sample.file}`).then((r) => r.blob());
    const file = new File([blob], sample.file, { type: sample.mimeType });
    if (live) return upload(file);
    const result = await fetch(`/samples/${sample.file}.result.json`).then((r) => r.json());
    const id = add({ name: sample.file, blob: file, mimeType: sample.mimeType, sample: true, ...fromResult(result) });
    update(id, (inv) => ({ history: [...inv.history, event('Read and checked', 'saved AI result for this sample')] }));
    await recheck(id, result.fields, result.lineItems);
    return id;
  }

  async function retry(id) {
    const inv = latest.current.find((i) => i.id === id);
    setInvoices((list) => list.filter((i) => i.id !== id));
    return upload(inv.blob);
  }

  // Saving runs the checks on the edited values (with this visit's other invoices for duplicates).
  async function save(id, fields, lineItems) {
    const validation = await api('/sandbox/validate', { method: 'POST', body: { invoice: { fields, lineItems }, others: others(id, invoices) } });
    const before = invoices.find((i) => i.id === id);
    const changed = Object.keys(fields).filter((k) => String(fields[k] ?? '') !== String(before.values[k] ?? '')).length;
    update(id, (inv) => ({ values: fields, lineItems, validation, history: [...inv.history, event('Edited', `${changed} field(s) changed; ${validation.failed} failed check(s)`)] }));
  }

  // Excel is built by the server from the extracted invoices sent and downloaded straight away.
  async function exportApproved() {
    const ready = invoices.filter((i) => i.values && !i.exportedAt);
    const body = { invoices: ready.map((i) => ({ id: i.id, fields: i.values, lineItems: i.lineItems, revision: i.revision, approvedAt: i.approvedAt?.slice(0, 10) ?? null })) };
    const blob = await api('/sandbox/export', { method: 'POST', body, as: 'blob' });
    const at = nowIso();
    const batch = { id: newId(), at, count: ready.length, blob };
    setExportsDone((list) => [batch, ...list]);
    const ids = new Set(ready.map((i) => i.id));
    setInvoices((list) => list.map((i) => (ids.has(i.id) ? { ...i, exportedAt: at, history: [...i.history, event('Exported to Excel')] } : i)));
    return batch;
  }

  const clear = () => {
    setInvoices([]);
    setExportsDone([]);
  };

  return useMemo(
    () => ({ invoices, exports: exportsDone, upload, addSample, retry, save, exportApproved, clear }),
    // The action functions close over the current lists, so they are rebuilt with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [invoices, exportsDone],
  );
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
