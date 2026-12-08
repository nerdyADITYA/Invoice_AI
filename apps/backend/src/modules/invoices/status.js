// Aditya: the invoice state machine (plan module 3). Every status change goes through setStatus, which
// checks the transition is allowed, guards against concurrent changes and writes an audit record.
// Transitions for review/approval are added with those modules (Weeks 4–5).
import { scoped } from '../../database/scoped.js';
import { HttpError } from '../../middleware/errors.js';
import { audit } from '../audit/audit.js';

const TRANSITIONS = {
  queued: ['processing', 'processing_failed'],
  processing: ['needs_review', 'queued', 'processing_failed'],
  processing_failed: ['queued'],
  // Aditya: Week 4 — "Re-extract" sends a reviewed invoice back through the AI pipeline.
  // Week 5 — submit for approval; reject returns it to review; "Request revision" reopens an approved one.
  needs_review: ['queued', 'pending_approval'],
  pending_approval: ['approved', 'needs_review'],
  approved: ['needs_review'],
};

// Aditya: Week 5 — `set` updates extra invoice columns in the same guarded write; `details` (e.g. a reason) goes into the audit record.
export async function setStatus(trx, invoice, to, { userId = null, ip = null, error = null, set = {}, details = {} } = {}) {
  if (!TRANSITIONS[invoice.status]?.includes(to)) throw new HttpError(409, `An invoice cannot go from ${invoice.status} to ${to}`);
  const updated = await scoped(trx, invoice.tenant_id)
    .from('invoices')
    .where({ id: invoice.id, status: invoice.status })
    .update({ ...set, status: to, last_error: error });
  if (!updated) throw new HttpError(409, 'The invoice was changed by someone else. Reload and try again.');
  await audit(trx, {
    tenantId: invoice.tenant_id,
    companyId: invoice.company_id,
    userId,
    action: 'invoice.status_change',
    entityType: 'invoice',
    entityId: invoice.id,
    details: { from: invoice.status, to, ...details, ...(error && { error }) },
    ip,
  });
  return { ...invoice, ...set, status: to, last_error: error };
}
