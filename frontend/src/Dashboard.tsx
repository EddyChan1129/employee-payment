import { useEffect, useState, type FormEvent } from "react";
import { api, ok, type Expense, type Session } from "./client";
import { Details, ErrorMessage, Json, useApi } from "./components";

type Latency = { sampleCount: number; p50: number | null; p95: number | null; p99: number | null };
type Metrics = {
  requestLatencyMs: Latency; workerProcessingMs: Latency; queue: Record<string, number>;
  queueBacklog: number; failedJobCount: number; outboxBacklog: number; workerState: string; relayState: string;
  pool: Record<string, number>;
};
const durations = (latency?: Latency) => {
  if (!latency?.sampleCount) return "No samples";
  return [latency.p50, latency.p95, latency.p99].map(value => value + " ms").join(" / ");
};

export function MetricCards({ token }: { token: string }) {
  const [metrics, setMetrics] = useState<Metrics>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const current = ok(await api<Metrics>("/metrics", { token }));
        if (active) { setMetrics(current); setError(""); }
      } catch (reason) {
        if (active) setError((reason as Error).message);
      }
    }
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [token]);

  return <section className="stack">
    <div className="section-heading"><h2>Live application metrics</h2><span>Refreshes every 5 seconds</span></div>
    <ErrorMessage message={error} />
    <div className="metric-grid">
      <div className="metric"><span>Queue backlog</span><strong>{metrics?.queueBacklog ?? "—"}</strong><small>Waiting and delayed jobs</small></div>
      <div className="metric"><span>Failed jobs</span><strong>{metrics?.failedJobCount ?? "—"}</strong><small>Retained in BullMQ</small></div>
      <div className="metric"><span>Outbox backlog</span><strong>{metrics?.outboxBacklog ?? "—"}</strong><small>Unpublished SQL rows</small></div>
      <div className="metric"><span>Worker / relay</span><strong className="compact">{metrics ? metrics.workerState + " / " + metrics.relayState : "—"}</strong><small>Process heartbeats</small></div>
      <div className="metric"><span>HTTP latency</span><strong className="compact">{durations(metrics?.requestLatencyMs)}</strong><small>p50 / p95 / p99 · {metrics?.requestLatencyMs.sampleCount ?? 0} samples</small></div>
      <div className="metric"><span>Worker duration</span><strong className="compact">{durations(metrics?.workerProcessingMs)}</strong><small>p50 / p95 / p99 · {metrics?.workerProcessingMs.sampleCount ?? 0} attempts</small></div>
    </div>
    {metrics && <Details name="Queue counts and SQL connection pool"><Json data={{ queue: metrics.queue, pool: metrics.pool }} /></Details>}
  </section>;
}

type TraceEntry = { at: string; component: string; outcome: string; durationMs?: number; reason?: string; jobId?: string };
type Trace = { entries: TraceEntry[]; audit: unknown[]; outbox: unknown[] };

export function TraceSearch({ token }: { token: string }) {
  const [correlationId, setCorrelationId] = useState("");
  const [trace, setTrace] = useState<Trace>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function search(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setTrace(undefined);
    try { setTrace(ok(await api<Trace>("/lab/trace/" + encodeURIComponent(correlationId.trim()), { token }))); }
    catch (reason) { setError((reason as Error).message); }
    finally { setLoading(false); }
  }
  return <section className="panel">
    <h2>Find a request trace</h2>
    <form className="search-form" onSubmit={search}>
      <label>Correlation ID<input value={correlationId} onChange={event => setCorrelationId(event.target.value)} required placeholder="Paste the X-Correlation-ID from an approval" /></label>
      <button className="primary" disabled={loading}>Find trace</button>
    </form>
    <ErrorMessage message={error} />
    {trace && <div className="stack">
      {!trace.entries.length && !trace.audit.length && !trace.outbox.length && <p>No trace records found.</p>}
      {!!trace.entries.length && <div className="table-wrap"><table>
        <thead><tr><th>Time</th><th>Component</th><th>Result</th><th>Duration</th></tr></thead>
        <tbody>{trace.entries.map((entry, index) => <tr key={index}>
          <td className="mono">{entry.at}</td><td>{entry.component}</td>
          <td>{entry.outcome}{entry.reason && " · " + entry.reason}</td><td>{entry.durationMs === undefined ? "—" : entry.durationMs + " ms"}</td>
        </tr>)}</tbody>
      </table></div>}
      <Details name="Structured trace and database records"><Json data={trace} /></Details>
    </div>}
  </section>;
}

export function Dashboard({ session, labEnabled }: { session: Session; labEnabled: boolean }) {
  const expenses = useApi<Expense[]>("/expenses", session.token);
  const count = (status: string) => expenses.data?.filter(expense => expense.status === status).length ?? "—";
  return <div className="stack">
    <section aria-label="Expense totals">
      <p className="lede">Review expenses in your account’s scope and follow them through approval and payment.</p>
      <ErrorMessage message={expenses.error} />
      <div className="metric-grid expenses">
        <div className="metric"><span>Visible expenses</span><strong>{expenses.data?.length ?? "—"}</strong><small>Latest 100 requests</small></div>
        <div className="metric"><span>Pending approval</span><strong>{count("PENDING_APPROVAL")}</strong><small>Waiting for a manager</small></div>
        <div className="metric"><span>Approved</span><strong>{count("APPROVED")}</strong><small>Ready for finance</small></div>
        <div className="metric"><span>Paid</span><strong>{count("PAID")}</strong><small>Payment recorded</small></div>
      </div>
    </section>
    {session.user.role === "Admin" && <>
      <MetricCards token={session.token} />
      {labEnabled && <TraceSearch token={session.token} />}
    </>}
  </div>;
}
