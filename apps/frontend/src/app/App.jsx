// Aditya: app shell — restores the session, picks the active company, and switches between pages.
// shortcut: page switching via state, so invoice links can't be bookmarked; add a router when notifications need deep links (Week 6).
import { useCallback, useEffect, useState } from 'react';
import LoginPage from '../pages/auth/LoginPage.jsx';
import DashboardPage from '../pages/dashboard/DashboardPage.jsx';
import InvoiceDetailPage from '../pages/invoices/InvoiceDetailPage.jsx';
import InvoicesPage from '../pages/invoices/InvoicesPage.jsx';
import ExportsPage from '../pages/exports/ExportsPage.jsx';
import VendorsPage from '../pages/vendors/VendorsPage.jsx';
import TenantsPage from '../pages/settings/TenantsPage.jsx';
import UsersPage from '../pages/settings/UsersPage.jsx';
import { api, getCompanyId, logout, refreshSession, setCompanyId } from '../services/api.js';

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = loading, null = signed out
  const [page, setPage] = useState('dashboard');
  const [openInvoiceId, setOpenInvoiceId] = useState(null);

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
  // Aditya: mirrors the backend's vendors.manage / invoices.upload permissions (the server still enforces them).
  const canEdit = isAdmin || company?.role === 'accountant';
  // Aditya: Week 5 — mirrors invoices.approve (admins and approvers) and invoices.export (same roles as editing).
  const canApprove = isAdmin || company?.role === 'approver';
  const pages = me.user.isSuperAdmin
    ? { tenants: 'Tenants' }
    : { dashboard: 'Dashboard', ...(company && { invoices: 'Invoices', vendors: 'Vendors' }), ...(canEdit && { exports: 'Exports' }), ...(isAdmin && { users: 'Users' }) };
  const current = pages[page] ? page : Object.keys(pages)[0];

  return (
    // Aditya: the page itself never scrolls sideways (overflow-x-clip); wide content such as the line-items table scrolls inside its own panel.
    <div className="min-h-screen overflow-x-clip">
      {/* Aditya: indigo header band with marigold mark and pill navigation (chosen "Indigo & Marigold" demo theme). */}
      <header className="flex flex-wrap items-center gap-6 bg-indigo-700 px-6 py-3 text-white">
        <span className="flex items-center gap-2">
          <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
            <circle cx="14" cy="14" r="13" fill="#e9a23b" />
            <path d="M8 9h12M8 14h12M8 19h7" stroke="#24307a" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span className="font-display text-lg font-bold">Invoice AI</span>
        </span>
        <nav className="flex flex-wrap gap-1">
          {Object.entries(pages).map(([key, label]) => (
            <button
              key={key}
              onClick={() => {
                setPage(key);
                setOpenInvoiceId(null);
              }}
              // Aditya: active page is a white pill on the indigo band; others are light text that brightens on hover.
              className={`rounded-full px-4 py-1.5 text-sm ${current === key ? 'bg-white font-semibold text-indigo-700' : 'text-indigo-200 hover:bg-indigo-600 hover:text-white'}`}>
              {label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          {me.companies.length > 0 && (
            <label className="flex items-center gap-2">
              <span className="sr-only">Company</span>
              <select
                // Aditya: dark text, since the select otherwise inherits the header band's white text and looks empty.
                className="input py-1 text-slate-900"
                value={company?.id ?? ''}
                onChange={(e) => {
                  setCompanyId(e.target.value);
                  setOpenInvoiceId(null);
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
          {/* Aditya: light-on-indigo user name and sign-out to suit the dark header band. */}
          <span className="text-indigo-200">{me.user.name}</span>
          <button
            className="rounded-full border border-indigo-300 px-4 py-1.5 text-sm text-white hover:bg-indigo-600"
            onClick={async () => {
              await logout();
              setMe(null);
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      {/* Aditya: full browser width so the document and review panel get the whole screen. */}
      <main className="w-full p-6">
        {/* Aditya: the dashboard's waiting list opens an invoice straight on the Invoices page. */}
        {current === 'dashboard' && (
          <DashboardPage
            key={company?.id}
            me={me}
            company={company}
            onOpenInvoice={(id) => {
              setPage('invoices');
              setOpenInvoiceId(id);
            }}
          />
        )}
        {current === 'invoices' &&
          (openInvoiceId ? (
            <InvoiceDetailPage key={openInvoiceId} id={openInvoiceId} canUpload={canEdit} canApprove={canApprove} canOverride={isAdmin} onBack={() => setOpenInvoiceId(null)} />
          ) : (
            <InvoicesPage key={company.id} canUpload={canEdit} onOpen={setOpenInvoiceId} />
          ))}
        {current === 'vendors' && <VendorsPage key={company.id} canManage={canEdit} />}
        {current === 'exports' && <ExportsPage key={company.id} />}
        {current === 'users' && <UsersPage key={company.id} currentUserId={me.user.id} company={company} onCompanyChanged={loadMe} />}
        {current === 'tenants' && <TenantsPage />}
      </main>
    </div>
  );
}
