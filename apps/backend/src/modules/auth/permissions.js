// Aditya: role → permission map. Roles are per company (user_company_access.role).
// Permissions are added here as each module needs them.
export const ROLES = ['company_admin', 'accountant', 'approver', 'viewer'];

const PERMISSIONS = {
  'company.manage': ['company_admin'],
  'users.manage': ['company_admin'],
  // Aditya: Week 2 — vendors and invoice intake. Approvers and viewers can read but not change.
  'vendors.manage': ['company_admin', 'accountant'],
  'invoices.upload': ['company_admin', 'accountant'],
  // Aditya: Week 4 — reviewing and correcting invoices (plan module 6: only accountants and company admins edit).
  'invoices.edit': ['company_admin', 'accountant'],
  // Aditya: Week 5 — approvals (within each user's approval limit), submitting despite failed checks
  // (audited, admins only) and Excel export (plan module 1 roles).
  'invoices.approve': ['company_admin', 'approver'],
  'invoices.override': ['company_admin'],
  'invoices.export': ['company_admin', 'accountant'],
};

export const can = (role, permission) => PERMISSIONS[permission]?.includes(role) ?? false;
