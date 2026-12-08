// Aditya: role → permission map. Roles are per company (user_company_access.role).
// Permissions are added here as each module needs them.
export const ROLES = ['company_admin', 'accountant', 'approver', 'viewer'];

const PERMISSIONS = {
  'company.manage': ['company_admin'],
  'users.manage': ['company_admin'],
};

export const can = (role, permission) => PERMISSIONS[permission]?.includes(role) ?? false;
