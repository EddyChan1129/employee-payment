import { useState, type FormEvent } from "react";
import { api, formatDate, ok, type Audit, type Expense, type Report, type Session } from "./client";
import { Details, ErrorMessage, Json, StatusBadge, useApi } from "./components";

type Item = { key: string; description: string; amount: string };
const emptyItem = (): Item => ({ key: crypto.randomUUID(), description: "", amount: "" });
const actions = {
  submit: "Submit", approve: "Approve", reject: "Reject", pay: "Mark paid",
} as const;

export function ExpensePage({ session, page }: { session: Session; page: "My Expenses" | "Pending Approvals" | "Finance" }) {
  const { user, token } = session;
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Expense>();
  const [formOpen, setFormOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const approvalPage = page === "Pending Approvals";
  const financePage = page === "Finance";
  const allowed = (!approvalPage && !financePage)
    || (approvalPage && ["Manager", "Admin"].includes(user.role))
    || (financePage && ["Finance", "Admin"].includes(user.role));
  const { data, error: listError } = useApi<Expense[]>(allowed ? "/expenses" : null, token, revision);
  const entries = data?.filter(expense => {
    if (approvalPage) return expense.status === "PENDING_APPROVAL";
    if (financePage) return expense.status === "APPROVED" || expense.status === "PAID";
    return true;
  });
  const detail = useApi<Expense & { items: { id: number; description: string; amount: string }[] }>(
    selected ? "/expenses/" + selected.id : null, token, revision,
  );

  async function act(expense: Expense, action: keyof typeof actions) {
    setBusy(true);
    setError("");
    try {
      const response = await api<Expense>("/expenses/" + expense.id + "/" + action, {
        token, body: { version: expense.version }, headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      const changed = ok(response);
      setNotice(actions[action] + " completed. Correlation ID " + response.correlationId);
      setSelected(current => current?.id === changed.id ? changed : current);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setRevision(count => count + 1);
      setBusy(false);
    }
  }

  if (!allowed) return <p className="panel">This page is available to {approvalPage ? "Managers" : "Finance"} and Admins.</p>;

  return <>
    <div className="toolbar">
      <p>{approvalPage ? "Review requests assigned to you." : financePage ? "Record payments for approved requests." : "Browse the reimbursement requests available to your account."}</p>
      {!approvalPage && !financePage && user.role === "Employee" &&
        <button className="primary" onClick={() => setFormOpen(value => !value)}>{formOpen ? "Close form" : "New expense"}</button>}
      <button onClick={() => setRevision(count => count + 1)}>Refresh</button>
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <ErrorMessage message={error || listError} />
    {formOpen && <ExpenseForm token={token} onCreated={() => {
      setFormOpen(false);
      setRevision(count => count + 1);
      setNotice("Draft saved. Submit it when you are ready.");
    }} />}
    <div className="panel table-wrap">
      {!entries?.length && <p>{data ? "No expenses in this view." : "Loading expenses…"}</p>}
      {!!entries?.length && <table>
        <thead><tr><th>Expense</th><th>Status</th><th>Total</th><th>Created</th><th>Actions</th></tr></thead>
        <tbody>{entries.map(expense => <tr key={expense.id}>
          <td><button className="text-button" onClick={() => setSelected(current => current?.id === expense.id ? undefined : expense)}>{expense.title}</button></td>
          <td><StatusBadge status={expense.status} /></td>
          <td className="number">{expense.currency} {expense.total}</td>
          <td>{formatDate(expense.createdAt)}</td>
          <td className="actions">
            {user.role === "Employee" && expense.status === "DRAFT" && <button disabled={busy} onClick={() => void act(expense, "submit")}>Submit</button>}
            {user.role === "Manager" && expense.status === "PENDING_APPROVAL" && <>
              <button className="primary" disabled={busy} onClick={() => void act(expense, "approve")}>Approve</button>
              <button disabled={busy} onClick={() => void act(expense, "reject")}>Reject</button>
            </>}
            {user.role === "Finance" && expense.status === "APPROVED" &&
              <button className="primary" disabled={busy} onClick={() => void act(expense, "pay")}>Mark paid</button>}
          </td>
        </tr>)}</tbody>
      </table>}
    </div>
    {selected && <section className="panel">
      <h2>{selected.title}</h2>
      <ErrorMessage message={detail.error} />
      {detail.data && <>
        <p className="mono">{detail.data.id} · version {detail.data.version}</p>
        <ul>{detail.data.items.map(item => <li key={item.id}>{item.description} · {selected.currency} {item.amount}</li>)}</ul>
      </>}
    </section>}
  </>;
}

function ExpenseForm({ token, onCreated }: { token: string; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [items, setItems] = useState([emptyItem()]);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  function update(index: number, field: "description" | "amount", value: string) {
    setItems(current => current.map((item, position) => position === index ? { ...item, [field]: value } : item));
    setKey(crypto.randomUUID());
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      ok(await api<Expense>("/expenses", {
        token, headers: { "Idempotency-Key": key },
        body: { title, items: items.map(({ description, amount }) => ({ description, amount })) },
      }));
      onCreated();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return <form className="panel form" onSubmit={save}>
    <h2>New expense</h2>
    <label>Title<input value={title} onChange={event => { setTitle(event.target.value); setKey(crypto.randomUUID()); }} required maxLength={120} /></label>
    {items.map((item, index) => <div className="form-row" key={item.key}>
      <label>Item {index + 1} description<input required maxLength={160} value={item.description} onChange={event => update(index, "description", event.target.value)} /></label>
      <label>Amount (HKD)<input required inputMode="decimal" pattern="(0|[1-9][0-9]{0,16})\.[0-9]{2}" placeholder="28.50" value={item.amount} onChange={event => update(index, "amount", event.target.value)} /></label>
      {items.length > 1 && <button type="button" onClick={() => {
        setItems(current => current.filter(value => value.key !== item.key));
        setKey(crypto.randomUUID());
      }}>Remove</button>}
    </div>)}
    <ErrorMessage message={error} />
    <div className="actions">
      <button className="primary" disabled={saving}>Save draft</button>
      <button type="button" disabled={items.length >= 50} onClick={() => {
        setItems(current => [...current, emptyItem()]);
        setKey(crypto.randomUUID());
      }}>Add item</button>
    </div>
  </form>;
}

export function AuditPage({ token }: { token: string }) {
  const { data, error } = useApi<Audit[]>("/audit", token);
  return <section className="panel table-wrap">
    <ErrorMessage message={error} />
    {!data?.length && <p>{data ? "No audit records in your scope." : "Loading audit history…"}</p>}
    {!!data?.length && <table><thead><tr><th>Transition</th><th>Expense</th><th>Actor</th><th>Recorded</th></tr></thead>
      <tbody>{data.map(row => <tr key={row.id}>
        <td>{row.fromStatus ?? "Created"} → {row.toStatus}</td><td><Details name={row.expenseId}><Json data={row} /></Details></td>
        <td>#{row.actorId}</td><td>{formatDate(row.createdAt)}</td>
      </tr>)}</tbody>
    </table>}
  </section>;
}

export function ExportPage({ token }: { token: string }) {
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reports = useApi<Report[]>("/exports", token, revision);
  async function create() {
    setBusy(true);
    setError("");
    try {
      ok(await api("/exports", { token, method: "POST" }));
      setRevision(count => count + 1);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function download(id: string) {
    setError("");
    try {
      const response = await fetch("/api/exports/" + id + "/download", { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) throw new Error("Download failed with HTTP " + response.status);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "expenses-" + id + ".csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (reason) { setError((reason as Error).message); }
  }
  return <>
    <div className="toolbar"><p>Export the expenses in your scope as CSV.</p>
      <button className="primary" onClick={() => void create()} disabled={busy}>Request CSV</button>
      <button onClick={() => setRevision(count => count + 1)}>Refresh</button>
    </div>
    <ErrorMessage message={error || reports.error} />
    <section className="panel table-wrap">
      {!reports.data?.length && <p>{reports.data ? "No exports yet." : "Loading exports…"}</p>}
      {!!reports.data?.length && <table><thead><tr><th>Requested</th><th>Status</th><th>Rows</th><th>Report</th></tr></thead>
        <tbody>{reports.data.map(report => <tr key={report.id}><td>{formatDate(report.createdAt)}</td>
          <td><StatusBadge status={report.status} /></td><td>{report.rowCount ?? "—"}</td>
          <td>{report.status === "COMPLETE" && <button onClick={() => void download(report.id)}>Download CSV</button>}</td>
        </tr>)}</tbody>
      </table>}
    </section>
  </>;
}
