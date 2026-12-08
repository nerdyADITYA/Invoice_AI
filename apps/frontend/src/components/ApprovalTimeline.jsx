// Aditya: demo-theme approval trail under the document — upload and each status change from the audit
// history as filled dots, then the step the invoice is waiting for as a hollow marigold dot.
import { useEffect, useState } from 'react';
import { api } from '../services/api.js';

const STEP = { processing: 'Reading started', needs_review: 'Read and checked', processing_failed: 'Reading failed', pending_approval: 'Sent for approval', approved: 'Approved' };
const NEXT = { queued: 'Waiting in the queue', processing: 'Reading the document', needs_review: 'Waiting for review', processing_failed: 'Needs a retry', pending_approval: 'Waiting for approval', approved: 'Ready to export' };

function describe(a) {
  if (a.action === 'invoice.upload') return 'Uploaded';
  const { from, to, reason } = a.details ?? {};
  if (to === 'needs_review' && from === 'pending_approval') return `Returned for changes${reason ? `: ${reason}` : ''}`;
  if (to === 'needs_review' && from === 'approved') return `Revision requested${reason ? `: ${reason}` : ''}`;
  return STEP[to] ?? `Status: ${to}`;
}

export default function ApprovalTimeline({ invoice }) {
  const [actions, setActions] = useState(null);

  useEffect(() => {
    // shortcut: fetches the same history the History tab loads; share one request if the page gets slow.
    api(`/invoices/${invoice.id}/history`).then(
      // Aditya: keep only milestones (skip queue/reading hops and repeated steps from re-extraction), latest 6, so the trail never squeezes the document.
      (h) => {
        const steps = h.actions.filter((a) => a.action === 'invoice.upload' || (a.action === 'invoice.status_change' && !['queued', 'processing'].includes(a.details?.to))).reverse();
        setActions(steps.filter((a, i) => i === 0 || describe(a) !== describe(steps[i - 1])).slice(-6));
      },
      () => setActions([]),
    );
  }, [invoice.id, invoice.rowVersion, invoice.status]);

  if (!actions) return null;
  const when = (at) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const next = invoice.exported ? null : NEXT[invoice.status];
  return (
    <ol aria-label="Approval trail" className="space-y-2 border-t border-indigo-200 px-4 py-3 text-sm text-indigo-900">
      {actions.map((a, i) => (
        <li key={i} className="flex items-center gap-2.5">
          <span className="size-2.5 shrink-0 rounded-full bg-indigo-700" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {describe(a)} <span className="text-indigo-500">· {a.by} · {when(a.at)}</span>
          </span>
        </li>
      ))}
      {invoice.exported && (
        <li className="flex items-center gap-2.5">
          <span className="size-2.5 shrink-0 rounded-full bg-indigo-700" aria-hidden="true" />
          Exported to Excel <span className="text-indigo-500">· {when(invoice.exported.at)}</span>
        </li>
      )}
      {next && (
        <li className="flex items-center gap-2.5 font-medium">
          <span className="size-2.5 shrink-0 rounded-full border-2 border-marigold-400" aria-hidden="true" />
          {next}
        </li>
      )}
    </ol>
  );
}
