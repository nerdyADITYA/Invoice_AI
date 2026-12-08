// Aditya: company-admin user management — list users, add one, change role, activate/deactivate.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../services/api.js';

const ROLES = [
  ['company_admin', 'Company Admin'],
  ['accountant', 'Accountant'],
  ['approver', 'Approver'],
  ['viewer', 'Viewer'],
];

export default function UsersPage({ currentUserId, company, onCompanyChanged }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState(null);

  const load = useCallback(() => api('/users').then((d) => setUsers(d.users), (e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  async function run(action) {
    setError(null);
    try {
      await action();
      await load();
      return true;
    } catch (err) {
      setError(err.data?.details?.[0]?.message ?? err.message);
      return false;
    }
  }

  async function addUser(e) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const body = Object.fromEntries(new FormData(formEl));
    if (await run(() => api('/users', { method: 'POST', body }))) formEl.reset();
  }

  const update = (id, body) => run(() => api(`/users/${id}`, { method: 'PATCH', body }));
  // Aditya: Week 5 — approval limit in rupees (blank = no limit), saved when the field loses focus.
  const saveLimit = (u, text) => {
    const value = text.trim() === '' ? null : Number(text.replace(/,/g, ''));
    if (value !== null && !(value >= 0)) return setError('Approval limit must be a number of rupees, or blank for no limit');
    if (value !== u.approvalLimit) update(u.id, { approvalLimit: value });
  };

  return (
    <div className="space-y-6">
      <section className="card">
        <h1 className="mb-4 text-xl font-semibold">Users</h1>
        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600">
            {error}
          </p>
        )}
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Approval limit (₹)</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const self = u.id === currentUserId;
              return (
                <tr key={u.id} className="border-t border-slate-100">
                  <td className="py-2">{u.name}</td>
                  <td>{u.email}</td>
                  <td>
                    <select className="input py-1" aria-label={`Role for ${u.name}`} value={u.role} disabled={self} onChange={(e) => update(u.id, { role: e.target.value })}>
                      {ROLES.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {['approver', 'company_admin'].includes(u.role) && (
                      <input
                        key={`${u.id}-${u.approvalLimit}`}
                        className="input w-36 py-1"
                        inputMode="decimal"
                        placeholder="No limit"
                        aria-label={`Approval limit for ${u.name}`}
                        defaultValue={u.approvalLimit ?? ''}
                        disabled={self}
                        title={self ? 'Another company admin can change your limit' : 'Blank means no limit'}
                        onBlur={(e) => saveLimit(u, e.target.value)}
                      />
                    )}
                  </td>
                  <td>
                    {self ? (
                      'You'
                    ) : (
                      <button className="btn-secondary" onClick={() => update(u.id, { isActive: !u.isActive })}>
                        {u.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="card space-y-2">
        <h2 className="text-lg font-semibold">Approvals</h2>
        <p className="text-sm text-slate-600">
          Company Admins and Approvers can approve invoices up to their approval limit. Someone who edited an invoice cannot approve it, so another
          person checks every correction.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={company.allowSelfApproval}
            onChange={(e) => run(() => api(`/companies/${company.id}/approval-settings`, { method: 'PATCH', body: { allowSelfApproval: e.target.checked } })).then(onCompanyChanged)}
          />
          Let people approve invoices they edited themselves (for very small teams; every change of this setting is recorded)
        </label>
      </section>

      <form onSubmit={addUser} className="card grid gap-3 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Add user</h2>
        <input name="name" placeholder="Full name" required className="input" aria-label="Full name" />
        <input name="email" type="email" placeholder="Email" required className="input" aria-label="Email" />
        <input name="password" type="password" placeholder="Initial password (min 10 characters)" minLength={10} required autoComplete="new-password" className="input" aria-label="Initial password" />
        <select name="role" className="input" aria-label="Role" defaultValue="accountant">
          {ROLES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="btn sm:col-span-2">Add user</button>
      </form>
    </div>
  );
}
