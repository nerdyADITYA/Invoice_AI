// Aditya: tenant isolation layer. MySQL has no row-level security, so every read/write of a
// tenant-owned table goes through here and gets tenant_id applied; code never adds it by hand.
export function scoped(trx, tenantId) {
  if (!tenantId) throw new Error('scoped() requires a tenantId');
  return {
    // Accepts "table" or "table as alias".
    from(table) {
      const alias = table.split(/\s+as\s+/i).pop();
      return trx(table).where(`${alias}.tenant_id`, tenantId);
    },
    insert(table, rows) {
      return trx(table).insert([rows].flat().map((row) => ({ ...row, tenant_id: tenantId })));
    },
  };
}
