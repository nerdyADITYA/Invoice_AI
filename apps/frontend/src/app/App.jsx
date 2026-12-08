// Aditya: app shell — restores the session, picks the active company, and switches between pages.
// shortcut: page switching via state; add a router once invoice pages need deep links (Week 2).
import { useCallback, useEffect, useState } from 'react';
import LoginPage from '../pages/auth/LoginPage.jsx';
import DashboardPage from '../pages/dashboard/DashboardPage.jsx';
import TenantsPage from '../pages/settings/TenantsPage.jsx';
import UsersPage from '../pages/settings/UsersPage.jsx';
import { api, getCompanyId, logout, refreshSession, setCompanyId } from '../services/api.js';

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = loading, null = signed out
  const [page, setPage] = useState('dashboard');

  const loadMe = useCallback(async () => {
    const data = await api('/auth/me');
    if (!data.companies.some((c) => c.id === getCompanyId())) setCompanyId(data.companies[0]?.id ?? null);
    setMe(data);
  }, []);

  useEffect(() => {
    refreshSession().then((ok) => (ok ? loadMe() : setMe(null)));
  }, [loadMe]);

  if (me === undefined) return <p className="p-8 text-slate-500">Loading…</p>;
  if (me === null) return <LoginPage onLoggedIn={loadMe} />;

  const company = me.companies.find((c) => c.id === getCompanyId());
  const isAdmin = company?.role === 'company_admin';
  const pages = me.user.isSuperAdmin ? { tenants: 'Tenants' } : { dashboard: 'Dashboard', ...(isAdmin && { users: 'Users' }) };
  const current = pages[page] ? page : Object.keys(pages)[0];

  return (
    <div className="min-h-screen">
      <header className="flex items-center gap-6 border-b border-slate-200 bg-white px-6 py-3">
        <span className="font-semibold text-indigo-700">Invoice AI</span>
        <nav className="flex gap-1">
          {Object.entries(pages).map(([key, label]) => (
            <button key={key} onClick={() => setPage(key)} className={`rounded-md px-3 py-1.5 text-sm ${current === key ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100'}`}>
              {label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          {me.companies.length > 0 && (
            <label className="flex items-center gap-2">
              <span className="sr-only">Company</span>
              <select
                className="input py-1"
                value={company?.id ?? ''}
                onChange={(e) => {
                  setCompanyId(e.target.value);
                  loadMe();
                }}
              >
                {me.companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="text-slate-600">{me.user.name}</span>
          <button
            className="btn-secondary"
            onClick={async () => {
              await logout();
              setMe(null);
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl p-6">
        {current === 'dashboard' && <DashboardPage me={me} company={company} />}
        {current === 'users' && <UsersPage key={company.id} currentUserId={me.user.id} />}
        {current === 'tenants' && <TenantsPage />}
      </main>
    </div>
  );
}
