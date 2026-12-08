// Aditya: Ampitics super-admin page — onboard a customer (tenant + first company + admin) and suspend/reactivate tenants.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../services/api.js';

export default function TenantsPage() {
  const [tenants, setTenants] = useState([]);
  const [error, setError] = useState(null);

  const load = useCallback(() => api('/tenants').then((d) => setTenants(d.tenants), (e) => setError(e.message)), []);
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
      setError(err.data?.details?.map((d) => `${d.path}: ${d.message}`).join(', ') || err.message);
      return false;
    }
  }

  async function create(e) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = Object.fromEntries(new FormData(formEl));
    const body = {
      name: f.name,
      company: { name: f.companyName, gstin: f.gstin.trim() || undefined },
      admin: { name: f.adminName, email: f.adminEmail, password: f.adminPassword },
    };
    if (await run(() => api('/tenants', { method: 'POST', body }))) formEl.reset();
  }

  return (
    <div className="space-y-6">
      <section className="card">
        <h1 className="mb-4 text-xl font-semibold">Tenants</h1>
        {error && (
          <p role="alert" className="mb-3 text-sm text-red-600">
            {error}
          </p>
        )}
        <ul className="divide-y divide-slate-100 text-sm">
          {tenants.map((t) => (
            <li key={t.id} className="flex items-center justify-between py-2">
              <span>
                {t.name} <span className="text-slate-500">({t.status})</span>
              </span>
              <button
                className="btn-secondary"
                onClick={() => run(() => api(`/tenants/${t.id}`, { method: 'PATCH', body: { status: t.status === 'active' ? 'suspended' : 'active' } }))}
              >
                {t.status === 'active' ? 'Suspend' : 'Reactivate'}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <form onSubmit={create} className="card grid gap-3 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Onboard customer</h2>
        <input name="name" placeholder="Customer (tenant) name" required className="input sm:col-span-2" aria-label="Tenant name" />
        <input name="companyName" placeholder="First company name" required className="input" aria-label="Company name" />
        <input name="gstin" placeholder="Company GSTIN (optional)" className="input uppercase" aria-label="Company GSTIN" />
        <input name="adminName" placeholder="Admin full name" required className="input" aria-label="Admin name" />
        <input name="adminEmail" type="email" placeholder="Admin email" required className="input" aria-label="Admin email" />
        <input name="adminPassword" type="password" placeholder="Admin initial password (min 10)" minLength={10} required autoComplete="new-password" className="input sm:col-span-2" aria-label="Admin initial password" />
        <button className="btn sm:col-span-2">Create tenant</button>
      </form>
    </div>
  );
}
