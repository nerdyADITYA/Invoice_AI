// Aditya: sign-in form.
import { useState } from 'react';
import { login } from '../../services/api.js';

export default function LoginPage({ onLoggedIn }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await login(form.get('email'), form.get('password'));
      await onLoggedIn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  // Aditya: demo-theme sign-in — indigo brand panel saying what the app does, form on the right; stacks on phones.
  return (
    <div className="flex min-h-screen flex-wrap">
      <section className="flex flex-[1_1_28rem] flex-col justify-between gap-10 bg-indigo-700 p-10 text-white">
        <span className="flex items-center gap-2">
          <svg width="32" height="32" viewBox="0 0 28 28" aria-hidden="true">
            <circle cx="14" cy="14" r="13" fill="#e9a23b" />
            <path d="M8 9h12M8 14h12M8 19h7" stroke="#24307a" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span className="font-display text-xl font-bold">Invoice AI</span>
        </span>
        <div className="max-w-lg space-y-6">
          <h2 className="font-display text-4xl font-bold leading-tight">Purchase invoices, read and checked before they reach your books.</h2>
          <ul className="space-y-3 text-indigo-100">
            {['Reads PDF and scanned GST invoices, line items included', 'Checks GSTINs, tax slabs, totals and duplicates', 'Review, approve and export to Excel in one place'].map((point) => (
              <li key={point} className="flex gap-3">
                <span className="mt-2 size-2 shrink-0 rounded-full bg-marigold-400" aria-hidden="true" />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <p className="text-sm text-indigo-200">by Ampitics</p>
      </section>
      <div className="flex flex-[1_1_24rem] items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm space-y-5">
          <h1 className="text-3xl font-bold text-indigo-900">Sign in</h1>
          <label className="block space-y-1 text-sm">
            <span>Email</span>
            <input name="email" type="email" autoComplete="username" required className="input py-2.5" />
          </label>
          <label className="block space-y-1 text-sm">
            <span>Password</span>
            <input name="password" type="password" autoComplete="current-password" required className="input py-2.5" />
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          <button className="btn w-full py-3" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
