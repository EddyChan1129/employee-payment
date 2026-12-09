import { useState } from "react";
import { api, ok, type ApiCall, type Session } from "./client";
import { Details, ErrorMessage, Json } from "./components";
import { MetricCards, TraceSearch } from "./Dashboard";
import { createScenarioContext } from "./scenario-context";
import { modules, type ScenarioResult } from "./scenarios";

function renderValue(value: unknown) {
  if (value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function LearningLab({ session, enabled }: { session: Session; enabled: boolean }) {
  const [moduleIndex, setModuleIndex] = useState(0);
  const [scenarioIndex, setScenarioIndex] = useState(0);
  const [password, setPassword] = useState("");
  const [calls, setCalls] = useState<ApiCall[]>([]);
  const [result, setResult] = useState<ScenarioResult>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [workerNotice, setWorkerNotice] = useState("");
  const currentModule = modules[moduleIndex];
  const scenario = currentModule.scenarios[scenarioIndex];

  function selectModule(index: number) {
    setModuleIndex(index);
    selectScenario(0);
  }
  function selectScenario(index: number) {
    setScenarioIndex(index);
    setCalls([]);
    setResult(undefined);
    setError("");
  }
  async function run() {
    setBusy(true);
    setResult(undefined);
    setCalls([]);
    setError("");
    try {
      const context = createScenarioContext(session, password, call => setCalls(current => [...current, call].slice(-220)));
      setResult(await scenario.run(context));
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function workerControl(state: "stopped" | "running") {
    try {
      const response = ok(await api<{ desiredState: string }>("/lab/worker", { token: session.token, body: { state } }));
      setWorkerNotice("Requested worker state: " + response.desiredState + ". Check the live metrics for the heartbeat.");
    } catch (reason) { setWorkerNotice((reason as Error).message); }
  }

  if (session.user.role !== "Admin") return <p className="panel">Sign in as Admin to run the Learning Lab scenarios.</p>;
  if (!enabled) return <p className="panel">Learning simulations are disabled. The Admin dashboard still shows live metrics.</p>;

  return <div className="stack">
    <p className="lede">Run controlled failures against the local API, then inspect the HTTP, SQL, and queue evidence.</p>
    <div className="tabs" role="group" aria-label="Learning modules">{modules.map((module, index) =>
      <button key={module.title} disabled={busy} aria-pressed={index === moduleIndex}
        onClick={() => selectModule(index)}>{module.title}</button>)}</div>
    <div className="lab-layout">
      <aside className="panel scenario-menu" aria-label="Scenarios">
        {currentModule.scenarios.map((entry, index) =>
          <button key={entry.title} disabled={busy} aria-pressed={index === scenarioIndex}
            onClick={() => selectScenario(index)}>{entry.title}</button>)}
      </aside>
      <section className="panel stack">
        <h2>{scenario.title}</h2>
        <p>{scenario.problem}</p>
        <p className="muted">{scenario.explanation}</p>
        {[0, 2, 4].includes(moduleIndex) && <label className="short-label">Demo password for scenario accounts
          <input type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} placeholder="Same as the demo login" />
        </label>}
        <div className="actions"><button className="primary" onClick={() => void run()} disabled={busy}>
          {busy ? "Running…" : "Run Test"}
        </button>{busy && <span aria-live="polite">{calls.length} HTTP responses received</span>}</div>
        <ErrorMessage message={error} />
        <Details name="Relevant source files"><ul className="file-list">{scenario.files.map(file => <li key={file}><code>{file}</code></li>)}</ul></Details>
      </section>
    </div>
    {result && <section className="panel stack">
      <h2>Expected vs actual</h2>
      {result.correlationId && <p className="mono">Correlation ID {result.correlationId}</p>}
      <div className="table-wrap"><table><thead><tr><th>Check</th><th>Expected</th><th>Actual</th><th>Result</th></tr></thead>
        <tbody>{result.checks.map(({ label, expected, actual }) => {
          const matched = JSON.stringify(expected) === JSON.stringify(actual);
          return <tr key={label}><td>{label}</td><td>{renderValue(expected)}</td><td>{renderValue(actual)}</td>
            <td className={matched ? "pass" : "fail"}>{matched ? "Pass" : "Fail"}</td></tr>;
        })}</tbody></table></div>
      {result.measurements && <div className="table-wrap">
        <table><caption>Observed measurements</caption>
          <thead><tr>{result.measurements.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
          <tbody>{result.measurements.rows.map((row, index) => <tr key={index}>
            {row.map((value, column) => <td key={column}>{value ?? "Unavailable"}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      <Details name="Database records and scenario evidence"><Json data={result.evidence} /></Details>
    </section>}
    {!!calls.length && <section className="panel"><h2>API requests and responses</h2>
      <ol className="request-list">{calls.map(call => <li key={call.requestId ?? call.path}>
        <Details name={call.method + " " + call.path + " · " + call.status + (call.replayed ? " · replayed" : "")}>
          <Json data={{ request: { body: call.body, headers: call.headers }, response: call.response,
            requestId: call.requestId, correlationId: call.correlationId }} />
        </Details>
      </li>)}</ol>
    </section>}
    {moduleIndex === 1 && <section className="panel stack">
      <h2>Worker controls</h2>
      <div className="actions">
        <button disabled={busy} onClick={() => void workerControl("stopped")}>Stop worker</button>
        <button disabled={busy} onClick={() => void workerControl("running")}>Restart worker</button>
      </div>
      {workerNotice && <p role="status">{workerNotice}</p>}
      <p><a href="http://localhost:4000/queues/" target="_blank" rel="noreferrer">Bull Board</a> · <a href="http://localhost:8025/" target="_blank" rel="noreferrer">Mailpit</a></p>
    </section>}
    {[1, 4].includes(moduleIndex) && <MetricCards token={session.token} />}
    {moduleIndex === 4 && <TraceSearch token={session.token} />}
  </div>;
}
