// Aditya: app shell — sandbox conversion: no sign-in; the dashboard opens straight away and every invoice of
// the visit lives in this tab's memory (useSandbox). Refresh or "Clear sandbox" wipes it all.
// shortcut: page switching via state, so invoice links can't be bookmarked; fine while invoices only live in the tab.
import { useEffect, useState } from 'react';
import InfoPill, { HintsProvider, useHints } from '../components/InfoPill.jsx';
import DashboardPage from '../pages/dashboard/DashboardPage.jsx';
import InvoiceDetailPage from '../pages/invoices/InvoiceDetailPage.jsx';
import InvoicesPage from '../pages/invoices/InvoicesPage.jsx';
import ExportsPage from '../pages/exports/ExportsPage.jsx';
import { useSandbox } from '../services/sandbox.js';

const PAGES = { dashboard: 'Dashboard', invoices: 'Invoices', exports: 'Exports' };

export default function App() {
  return (
    <HintsProvider>
      <AppShell />
    </HintsProvider>
  );
}

function AppShell() {
  const { showHints, toggleHints } = useHints();
  const sandbox = useSandbox();
  const [page, setPage] = useState('dashboard');
  const [openInvoiceId, setOpenInvoiceId] = useState(null);
  const go = (key, id = null) => {
    setPage(key);
    setOpenInvoiceId(id);
  };

  // Aditya: nothing is saved anywhere, so leaving or refreshing the tab with invoices in it asks first.
  const hasWork = sandbox.invoices.length > 0;
  useEffect(() => {
    if (!hasWork) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasWork]);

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
          {Object.entries(PAGES).map(([key, label]) => (
            <button
              key={key}
              onClick={() => go(key)}
              // Aditya: active page is a white pill on the indigo band; others are light text that brightens on hover.
              className={`rounded-full px-4 py-1.5 text-sm ${page === key ? 'bg-white font-semibold text-indigo-700' : 'text-indigo-200 hover:bg-indigo-600 hover:text-white'}`}>
              {label}
            </button>
          ))}
        </nav>
        {/* Aditya: sandbox notice, guide toggle and wipe button where the company picker and sign-out used to be. */}
        <div className="ml-auto flex flex-wrap items-center gap-2.5 text-sm">
          <InfoPill variant="popover" tone="marigold" align="right" alwaysShow label="Sandbox · nothing is stored">
            <p className="font-semibold text-indigo-900">Private in-browser sandbox</p>
            <p className="mt-1">Uploaded invoices are read in memory and never saved to disk or a database. Everything lives in this browser tab and clears when you refresh or click <b>Clear sandbox</b>.</p>
          </InfoPill>
          <button
            type="button"
            onClick={toggleHints}
            aria-pressed={showHints}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition ${showHints ? 'border-indigo-300 bg-indigo-600 text-white' : 'border-indigo-400/60 text-indigo-200 hover:bg-indigo-600 hover:text-white'}`}
            title="Show or hide guided info pills across the app"
          >
            Guide: {showHints ? 'On' : 'Off'}
          </button>
          <button
            className="rounded-full border border-indigo-300 px-4 py-1.5 text-sm text-white hover:bg-indigo-600 disabled:opacity-50"
            disabled={!hasWork}
            onClick={() => {
              if (window.confirm('Remove every invoice and export from this sandbox?')) {
                sandbox.clear();
                go(page);
              }
            }}
          >
            Clear sandbox
          </button>
        </div>
      </header>
      {/* Aditya: full browser width so the document and review panel get the whole screen. */}
      <main className="w-full p-6">
        {page === 'dashboard' && <DashboardPage sandbox={sandbox} onOpenInvoice={(id) => go('invoices', id)} onStart={() => go('invoices')} />}
        {page === 'invoices' &&
          (openInvoiceId && sandbox.invoices.some((i) => i.id === openInvoiceId) ? (
            <InvoiceDetailPage key={openInvoiceId} sandbox={sandbox} id={openInvoiceId} onBack={() => setOpenInvoiceId(null)} />
          ) : (
            <InvoicesPage sandbox={sandbox} onOpen={setOpenInvoiceId} />
          ))}
        {page === 'exports' && <ExportsPage sandbox={sandbox} />}
      </main>
    </div>
  );
}
