// Aditya: Week 4 review form (plan module 6, right-hand side): every field editable with its confidence
// and validation messages, line items, recalculate, save (Ctrl+S; saving re-runs the checks). Focusing a field
// highlights where the AI read it on the document. Sandbox conversion: no vendor master, and saving goes to
// the tab's sandbox store (onSave) instead of the server's database.
import { useEffect, useMemo, useState } from 'react';
import { formatInr } from '../utils/format.js';
import InfoPill from './InfoPill.jsx';

const GROUPS = [
  ['Supplier', ['supplier_name', 'supplier_gstin', 'supplier_address', 'supplier_state']],
  ['Buyer', ['buyer_name', 'buyer_gstin', 'buyer_address', 'place_of_supply']],
  ['Invoice', ['document_type', 'invoice_number', 'invoice_date', 'due_date', 'po_number', 'payment_terms', 'currency', 'reverse_charge', 'irn', 'ack_number', 'ack_date', 'original_invoice_number']],
  ['Taxes and totals', ['subtotal', 'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off', 'grand_total', 'amount_in_words']],
];
const LINE_FIELDS = ['description', 'hsn_sac', 'quantity', 'unit', 'rate', 'discount', 'taxable_value', 'gst_rate', 'cgst', 'sgst', 'igst', 'cess', 'total'];
const NUMBERS = new Set(['subtotal', 'discount', 'taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off', 'grand_total', 'quantity', 'rate', 'taxable_value', 'gst_rate', 'total']);
const DATES = new Set(['invoice_date', 'due_date', 'ack_date']);
const LABELS = { supplier_gstin: 'GSTIN', buyer_gstin: 'GSTIN', supplier_name: 'Name', buyer_name: 'Name', supplier_address: 'Address', buyer_address: 'Address', supplier_state: 'State', hsn_sac: 'HSN/SAC', gst_rate: 'GST %', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', tcs: 'TCS', irn: 'IRN', po_number: 'PO number', ack_number: 'Ack no.', ack_date: 'Ack date' };
const label = (key) => LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1).replaceAll('_', ' ');
const LEVELS = { verified: ['Verified', 'bg-emerald-100 text-emerald-800'], high: ['High', 'bg-green-100 text-green-800'], medium: ['Medium', 'bg-amber-100 text-amber-800'], low: ['Low', 'bg-red-100 text-red-800'], edited: ['Edited', 'bg-indigo-100 text-indigo-800'] };

const toText = (v) => (v === null || v === undefined ? '' : String(v));
const draftFrom = (invoice) => ({
  values: Object.fromEntries(Object.entries(invoice.values).map(([k, v]) => [k, typeof v === 'boolean' ? v : toText(v)])),
  lineItems: invoice.lineItems.map((it) => Object.fromEntries(Object.entries(it).map(([k, v]) => [k, toText(v)]))),
});
// Element ids per field, so validation messages can move focus to the field they are about.
const lineMatch = (field) => field?.match(/^line (\d+)(?: · (\w+))?$/);
const idFor = (field) => {
  const m = lineMatch(field);
  if (m) return `l-${Number(m[1]) - 1}-${m[2] ?? 'description'}`;
  return field ? `f-${field}` : null;
};

function parseNumber(text, where) {
  if (text.trim() === '') return null;
  const n = Number(text.replace(/[,₹\s]/g, ''));
  if (!Number.isFinite(n)) throw new Error(`${where}: "${text}" is not a number`);
  return n;
}

// Aditya: demo-theme summary at the top of the review — a ring with the share of read fields the AI is sure
// of (high or verified), and a count of fields and lines that still need a person to look.
function ConfidenceSummary({ extraction, failed }) {
  const headerLevels = Object.values(extraction.confidence.header).filter(Boolean);
  if (headerLevels.length === 0) return null;
  const sure = headerLevels.filter((l) => l === 'high' || l === 'verified').length;
  const percent = Math.round((sure / headerLevels.length) * 100);
  const unsure = (l) => l === 'medium' || l === 'low';
  const fields = headerLevels.filter(unsure).length;
  const lines = extraction.confidence.lineItems.filter((line) => Object.values(line ?? {}).some(unsure)).length;
  const toCheck = [fields && `${fields} field${fields > 1 ? 's' : ''}`, lines && `${lines} line${lines > 1 ? 's' : ''}`, failed && `${failed} failed check${failed > 1 ? 's' : ''}`].filter(Boolean);
  const circumference = 2 * Math.PI * 22;
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-indigo-50 px-4 py-3">
      <svg width="56" height="56" viewBox="0 0 52 52" role="img" aria-label={`${percent}% of fields read with high confidence`}>
        <circle cx="26" cy="26" r="22" fill="none" stroke="#c9ceef" strokeWidth="6" />
        <circle cx="26" cy="26" r="22" fill="none" stroke={percent >= 80 ? '#24307a' : '#e9a23b'} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${(percent / 100) * circumference} ${circumference}`} transform="rotate(-90 26 26)" />
        <text x="26" y="30" textAnchor="middle" fontSize="12" fontWeight="600" fill="#1b2560">
          {percent}
        </text>
      </svg>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-display text-base font-bold text-indigo-900">{`${percent}% of fields read with high confidence`}</p>
          <InfoPill variant="popover" align="right" label="About confidence">
            <p>Confidence comes from deterministic checks—not AI guesses:</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              <li><b>Verified:</b> decoded from an e-invoice QR.</li>
              <li><b>High:</b> matched on the page and confirmed by GSTIN/math checks.</li>
              <li><b>Medium / Low:</b> outlined in marigold so you can double-check quickly.</li>
            </ul>
          </InfoPill>
        </div>
        <p className="text-slate-600">{toCheck.length ? `${toCheck.join(', ')} need a look` : 'Nothing needs a second look'}</p>
      </div>
    </div>
  );
}

// Aditya: wide values (addresses, amount in words, IRN) take a full row in the field-card grid.
const WIDE = new Set(['supplier_address', 'buyer_address', 'amount_in_words', 'irn']);

function Badge({ level }) {
  if (!level) return null;
  const [text, style] = LEVELS[level];
  return <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${style}`}>{text}</span>;
}

export default function ReviewPanel({ invoice, editable, onSave, onHighlight, onDirtyChange }) {
  const [draft, setDraft] = useState(() => draftFrom(invoice));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showPassed, setShowPassed] = useState(false);
  const extraction = invoice.extraction;

  // A new version (save, checks finishing) replaces the draft.
  useEffect(() => {
    setDraft(draftFrom(invoice));
    setDirty(false);
  }, [invoice]);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const issues = useMemo(() => (invoice.validation?.results ?? []).filter((r) => r.severity !== 'passed').sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'failed' ? -1 : 1)), [invoice.validation]);
  const issuesFor = (field) => issues.filter((r) => r.field === field);

  const change = (update) => {
    setDraft((d) => update(structuredClone(d)));
    setDirty(true);
  };
  const setValue = (key, value) => change((d) => ((d.values[key] = value), d));
  const setLine = (i, key, value) => change((d) => ((d.lineItems[i][key] = value), d));

  const level = (key, extracted, current, confidence) => {
    if (extracted && toText(extracted.value) !== toText(current) && !(extracted.value === null && current === '')) return 'edited';
    return confidence ?? null;
  };

  function payload() {
    const fields = {};
    for (const [k, v] of Object.entries(draft.values)) fields[k] = typeof v === 'boolean' ? v : NUMBERS.has(k) ? parseNumber(v, label(k)) : v.trim() === '' ? null : v.trim();
    const lineItems = draft.lineItems.map((it, i) => {
      const out = {};
      for (const k of LINE_FIELDS) out[k] = NUMBERS.has(k) ? parseNumber(it[k] ?? '', `Line ${i + 1} ${label(k)}`) : (it[k] ?? '').trim() || null;
      return out;
    });
    return { fields, lineItems };
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const { fields, lineItems } = payload();
      await onSave(fields, lineItems);
    } catch (err) {
      setError(err.data?.details?.map((d) => `${d.path}: ${d.message}`).join('; ') || err.message);
    } finally {
      setBusy(false);
    }
  }

  // Fill header totals from the line items (taxable value and taxes), then the grand total.
  function recalculate() {
    change((d) => {
      const lines = d.lineItems;
      const total = (k) => lines.reduce((s, it) => s + (Number(String(it[k] ?? '').replace(/,/g, '')) || 0), 0);
      const fix = (n) => (Math.round(n * 100) / 100).toFixed(2);
      if (lines.length && lines.every((it) => String(it.taxable_value ?? '').trim() !== '')) d.values.taxable_amount = fix(total('taxable_value'));
      for (const k of ['cgst', 'sgst', 'igst', 'cess']) if (lines.some((it) => String(it[k] ?? '').trim() !== '')) d.values[k] = fix(total(k));
      const v = (k) => Number(String(d.values[k] ?? '').replace(/,/g, '')) || 0;
      d.values.grand_total = fix(['taxable_amount', 'cgst', 'sgst', 'igst', 'cess', 'other_charges', 'tcs', 'round_off'].reduce((s, k) => s + v(k), 0));
      return d;
    });
  }

  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (editable && !busy) save();
    }
  }

  const fieldInput = (key) => {
    const value = draft.values[key];
    const common = { id: `f-${key}`, disabled: !editable, onFocus: () => onHighlight(extraction?.header[key]) };
    if (key === 'reverse_charge') return <input type="checkbox" {...common} checked={value === true} onChange={(e) => setValue(key, e.target.checked)} />;
    if (key === 'document_type')
      return (
        <select className="input" {...common} value={value} onChange={(e) => setValue(key, e.target.value)}>
          <option value="">—</option>
          <option value="invoice">Invoice</option>
          <option value="credit_note">Credit note</option>
          <option value="debit_note">Debit note</option>
        </select>
      );
    return (
      <input
        className={`input ${NUMBERS.has(key) ? 'text-right tabular-nums' : ''}`}
        {...common}
        type={DATES.has(key) ? 'date' : 'text'}
        inputMode={NUMBERS.has(key) ? 'decimal' : undefined}
        value={value}
        onChange={(e) => setValue(key, e.target.value)}
      />
    );
  };

  const messages = (list) =>
    list.map((r, i) => (
      <p key={i} className={`text-xs ${r.severity === 'failed' ? 'text-red-700' : 'text-amber-700'}`}>
        {r.severity === 'failed' ? '✖' : '⚠'} {r.message}
        {r.expected !== undefined && r.expected !== null && ` (expected ${r.expected}${r.actual !== undefined ? `, found ${r.actual}` : ''})`}
      </p>
    ));

  const focusField = (field) => {
    const el = document.getElementById(idFor(field));
    el?.focus();
    // Aditya: inline 'nearest' so a field in the wide line-items table never drags the page sideways.
    el?.scrollIntoView({ block: 'center', inline: 'nearest' });
  };
  const passed = (invoice.validation?.results ?? []).filter((r) => r.severity === 'passed');

  return (
    <div className="space-y-4 text-sm" onKeyDown={onKeyDown}>
      {editable && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white py-2">
          <button className="btn" onClick={save} disabled={busy} title="Save changes (Ctrl+S)">
            {busy ? 'Saving…' : 'Save'}
          </button>
          <button className="btn-secondary" onClick={recalculate} disabled={busy}>
            Recalculate totals
          </button>
          <InfoPill variant="popover" label="How editing works">
            <p>Edit any field or line item, then click <b>Save</b> (or press <b>Ctrl+S</b>) to re-run GST, arithmetic, and duplicate checks.</p>
            <p className="mt-1"><b>Recalculate totals</b> sums line-item taxable values and taxes into the header totals automatically.</p>
          </InfoPill>
          {dirty && <span className="self-center text-xs text-amber-700">Unsaved changes</span>}
        </div>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}

      {extraction && <ConfidenceSummary extraction={extraction} failed={invoice.validation?.failed ?? 0} />}

      <section aria-label="Validation" className="rounded border border-slate-200 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">
            Validation: {invoice.validation ? `${invoice.validation.failed} failed, ${invoice.validation.warnings} warning(s)` : 'not run yet'}
          </h2>
          {issues.length > 0 && <InfoPill tone="marigold">Click an issue to jump to its field</InfoPill>}
        </div>
        <ul className="mt-1 space-y-1">
          {issues.map((r, i) => (
            <li key={i}>
              <button className={`text-left text-xs hover:underline ${r.severity === 'failed' ? 'text-red-700' : 'text-amber-700'}`} onClick={() => focusField(r.field)} disabled={!idFor(r.field)}>
                {r.severity === 'failed' ? '✖' : '⚠'} <span className="font-medium">{r.field ?? 'Invoice'}</span>: {r.message}
              </button>
            </li>
          ))}
        </ul>
        {passed.length > 0 && (
          <button className="mt-1 text-xs text-slate-500 hover:underline" onClick={() => setShowPassed((s) => !s)} aria-expanded={showPassed}>
            {passed.length} check(s) passed
          </button>
        )}
        {showPassed && <p className="text-xs text-slate-500">{passed.map((r) => r.ruleId).join(', ')}</p>}
      </section>

      {GROUPS.map(([title, keys]) => (
        <section key={title} aria-label={title}>
          <h2 className="mb-2 font-medium">{title}</h2>
          {/* Aditya: each field is a small card (label + confidence on top, value below); unsure or failing ones get a marigold ring so they stand out. */}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2">
            {keys.map((key) => {
              const badge = level(key, extraction?.header[key], draft.values[key], extraction?.confidence.header[key]);
              const flagged = badge === 'medium' || badge === 'low' || issuesFor(key).length > 0;
              return (
                <div key={key} className={`rounded-xl bg-white p-3 ring-1 ${flagged ? 'ring-2 ring-marigold-400' : 'ring-slate-200'} ${WIDE.has(key) ? 'col-span-full' : ''}`}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label htmlFor={`f-${key}`} className="text-xs text-slate-600">
                      {label(key)}
                    </label>
                    <Badge level={badge} />
                  </div>
                  {fieldInput(key)}
                  {messages(issuesFor(key))}
                </div>
              );
            })}
          </div>
        </section>
      ))}

      <section aria-label="Line items">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="font-medium">Line items ({draft.lineItems.length})</h2>
          <InfoPill tone="indigo">Edit quantities/rates, then click Recalculate totals</InfoPill>
          {editable && (
            <button className="btn-secondary ml-auto text-xs" onClick={() => change((d) => (d.lineItems.push({}), d))}>
              + Add line
            </button>
          )}
        </div>
        {/* Aditya: each line is a card of labelled fields (was a 13-column table that needed sideways scrolling).
            Unsure, edited or failing values get a marigold or red outline and a dot, so corrections stand out. */}
        <ol className="space-y-3">
          {draft.lineItems.map((it, i) => {
            const lineMessages = issuesFor(`line ${i + 1}`);
            return (
              <li key={i} className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
                <div className="mb-2 flex items-center gap-2">
                  <span className="font-display font-bold text-indigo-900">Line {i + 1}</span>
                  {editable && (
                    <button className="ml-auto rounded-full px-2 text-red-700 hover:bg-red-50" aria-label={`Remove line ${i + 1}`} onClick={() => change((d) => (d.lineItems.splice(i, 1), d))}>
                      ×
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-2">
                  {LINE_FIELDS.map((k) => {
                    const extracted = extraction?.lineItems[i]?.[k];
                    const lineIssues = issuesFor(`line ${i + 1} · ${k}`);
                    const badge = level(k, extracted, it[k] ?? '', extraction?.confidence.lineItems[i]?.[k]);
                    const failed = lineIssues.some((r) => r.severity === 'failed');
                    const flagged = failed || lineIssues.length > 0 || badge === 'low' || badge === 'medium' || badge === 'edited';
                    return (
                      <label key={k} className={`block min-w-0 ${k === 'description' ? 'col-span-full' : ''}`}>
                        <span className="mb-0.5 flex items-center gap-1 text-[11px] text-slate-500">
                          {label(k)}
                          {flagged && <span className={`size-1.5 rounded-full ${failed ? 'bg-red-600' : badge === 'edited' ? 'bg-indigo-600' : 'bg-marigold-400'}`} aria-hidden="true" />}
                        </span>
                        <input
                          id={`l-${i}-${k}`}
                          aria-label={`Line ${i + 1} ${label(k)}`}
                          className={`input px-2 py-1 text-sm ${NUMBERS.has(k) ? 'text-right tabular-nums' : ''} ${failed ? 'border-red-500 ring-1 ring-red-300' : flagged ? 'border-marigold-400 ring-1 ring-marigold-400' : ''}`}
                          disabled={!editable}
                          value={it[k] ?? ''}
                          inputMode={NUMBERS.has(k) ? 'decimal' : undefined}
                          title={lineIssues.map((r) => r.message).join('\n') || (badge ? `Confidence: ${badge}` : undefined)}
                          onFocus={() => onHighlight(extracted)}
                          onChange={(e) => setLine(i, k, e.target.value)}
                        />
                      </label>
                    );
                  })}
                </div>
                {messages(lineMessages.concat(LINE_FIELDS.flatMap((k) => issuesFor(`line ${i + 1} · ${k}`))))}
              </li>
            );
          })}
        </ol>
        {draft.values.grand_total !== '' && !Number.isNaN(Number(draft.values.grand_total.replace?.(/,/g, ''))) && (
          <p className="mt-2 text-right font-medium">Grand total {formatInr(Number(draft.values.grand_total.replace(/,/g, '')))}</p>
        )}
      </section>
    </div>
  );
}
