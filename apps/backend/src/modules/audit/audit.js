// Aditya: write one immutable audit record. Call it inside the same transaction as the change it records.
export function audit(trx, { tenantId = null, companyId = null, userId = null, action, entityType = null, entityId = null, details = null, ip = null }) {
  return trx('audit_logs').insert({
    tenant_id: tenantId,
    company_id: companyId,
    user_id: userId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details: details ? JSON.stringify(details) : null,
    ip,
  });
}
