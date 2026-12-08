// Aditya: Week 1 dashboard — shows the active company and the user's role there; metrics arrive in Week 6.
const ROLE_LABELS = { company_admin: 'Company Admin', accountant: 'Accountant', approver: 'Approver', viewer: 'Viewer' };

export default function DashboardPage({ me, company }) {
  if (!company) return <p className="card text-slate-600">You don’t have access to any company yet. Ask your company admin.</p>;
  return (
    <div className="card space-y-2">
      <h1 className="text-xl font-semibold">Welcome, {me.user.name}</h1>
      <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
        <dt className="text-slate-500">Company</dt>
        <dd>{company.name}</dd>
        <dt className="text-slate-500">GSTIN</dt>
        <dd>{company.gstin ?? '—'}</dd>
        <dt className="text-slate-500">Your role</dt>
        <dd>{ROLE_LABELS[company.role]}</dd>
      </dl>
    </div>
  );
}
