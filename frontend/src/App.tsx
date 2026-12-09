import { useState, type FormEvent } from "react";
import { accountEmails, login, type Session } from "./client";
import { ErrorMessage, useApi } from "./components";
import { Dashboard } from "./Dashboard";
import { AuditPage, ExpensePage, ExportPage } from "./ExpensePages";
import { LearningLab } from "./LearningLab";

const pages = ["Dashboard", "My Expenses", "Pending Approvals", "Finance", "Audit Logs", "Export Reports", "Learning Lab"] as const;
type Page = typeof pages[number];

const demoAccounts = [
  ["Employee A", accountEmails.employeeA], ["Employee B", accountEmails.employeeB],
  ["Manager A", accountEmails.managerA], ["Manager B", accountEmails.managerB],
  ["Finance", accountEmails.finance], ["Admin", accountEmails.admin],
];

function LoginForm({ onLogin }: { onLogin: (session: Session) => void }) {
  const [email, setEmail] = useState(accountEmails.employeeA);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try { onLogin(await login(email, password)); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <main className="login">
    <div className="login-panel">
      <p className="brand">Expense Learning Lab</p>
      <h1>Sign in</h1>
      <p>Choose a demo account to work through the reimbursement workflow.</p>
      <form className="form" onSubmit={submit}>
        <label>Demo account<select value={email} onChange={event => setEmail(event.target.value)}>
          {demoAccounts.map(([name, address]) => <option key={address} value={address}>{name} · {address}</option>)}
        </select></label>
        <label>Password<input type="password" required autoComplete="current-password" value={password}
          onChange={event => setPassword(event.target.value)} /></label>
        <ErrorMessage message={error} />
        <button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  </main>;
}

function Workspace({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const [page, setPage] = useState<Page>("Dashboard");
  const settings = useApi<{ labEnabled: boolean }>("/settings", session.token);
  const labEnabled = settings.data?.labEnabled === true;
  return <div className="shell">
    <aside className="sidebar">
      <div className="sidebar-brand">Expense<br /> Learning Lab</div>
      <nav aria-label="Workspace">{pages.map(name =>
        <button key={name} aria-current={page === name ? "page" : undefined} onClick={() => setPage(name)}>{name}</button>)}</nav>
      <a href="http://localhost:4000/docs/" target="_blank" rel="noreferrer">API reference ↗</a>
    </aside>
    <main className="workspace">
      <header className="topbar">
        <span>{session.user.name} <small>{session.user.role}</small></span>
        <button onClick={onLogout}>Switch account</button>
      </header>
      <div className="content">
        <h1>{page}</h1>
        <ErrorMessage message={settings.error} />
        {page === "Dashboard" && <Dashboard session={session} labEnabled={labEnabled} />}
        {(page === "My Expenses" || page === "Pending Approvals" || page === "Finance") &&
          <ExpensePage key={page} session={session} page={page} />}
        {page === "Audit Logs" && <AuditPage token={session.token} />}
        {page === "Export Reports" && <ExportPage token={session.token} />}
        {page === "Learning Lab" && <LearningLab session={session} enabled={labEnabled} />}
      </div>
    </main>
  </div>;
}

export function App() {
  const [session, setSession] = useState<Session>();
  if (!session) return <LoginForm onLogin={setSession} />;
  return <Workspace session={session} onLogout={() => setSession(undefined)} />;
}
