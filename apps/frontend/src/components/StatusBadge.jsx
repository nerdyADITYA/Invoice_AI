// Aditya: invoice status label with colour and text (colour is never the only signal).
const STYLES = {
  queued: ['Queued', 'bg-slate-100 text-slate-700'],
  processing: ['Processing', 'bg-blue-100 text-blue-800'],
  needs_review: ['Needs review', 'bg-amber-100 text-amber-800'],
  processing_failed: ['Failed', 'bg-red-100 text-red-800'],
  // Aditya: Week 5 — approval workflow statuses.
  pending_approval: ['Pending approval', 'bg-violet-100 text-violet-800'],
  approved: ['Approved', 'bg-green-100 text-green-800'],
};

export const STATUS_LABELS = Object.fromEntries(Object.entries(STYLES).map(([k, [label]]) => [k, label]));

export default function StatusBadge({ status }) {
  const [label, style] = STYLES[status] ?? [status, 'bg-slate-100 text-slate-700'];
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>{label}</span>;
}
