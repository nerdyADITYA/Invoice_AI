// Aditya: demo-theme approval trail under the document — the invoice's own history (sandbox store) as filled
// dots, latest 6, then the step the invoice is waiting for as a hollow marigold dot.
const NEXT = { processing: 'Reading the document', needs_review: 'Ready to review & export', processing_failed: 'Needs a retry' };

export default function ApprovalTimeline({ invoice }) {
  const when = (at) => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const next = invoice.exportedAt ? null : NEXT[invoice.status];
  return (
    <ol aria-label="Activity trail" className="space-y-2 border-t border-indigo-200 px-4 py-3 text-sm text-indigo-900">
      {invoice.history.slice(-6).map((e, i) => (
        <li key={i} className="flex items-center gap-2.5">
          <span className="size-2.5 shrink-0 rounded-full bg-indigo-700" aria-hidden="true" />
          <span className="min-w-0 truncate" title={e.detail}>
            {e.action}
            {e.detail && `: ${e.detail}`} <span className="text-indigo-500">· {when(e.at)}</span>
          </span>
        </li>
      ))}
      {next && (
        <li className="flex items-center gap-2.5 font-medium">
          <span className="size-2.5 shrink-0 rounded-full border-2 border-marigold-400" aria-hidden="true" />
          {next}
        </li>
      )}
    </ol>
  );
}
