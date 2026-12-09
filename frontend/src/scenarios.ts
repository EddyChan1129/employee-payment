import { type Expense } from "./client";
import { until, type EventEvidence, type ScenarioContext } from "./scenario-context";

export type Check = { label: string; expected: unknown; actual: unknown };
type Measurements = { columns: string[]; rows: (string | number | null)[][] };
export type ScenarioResult = { checks: Check[]; evidence: unknown; correlationId?: string; measurements?: Measurements };
export type Scenario = {
  title: string; problem: string; explanation: string; files: string[];
  run: (context: ScenarioContext) => Promise<ScenarioResult>;
};
const check = (label: string, expected: unknown, actual: unknown) => ({ label, expected, actual });
const modulePath = "backend/src/modules/";
const workflow = modulePath + "expenses/workflow.ts";
const scope = modulePath + "expenses/queries.ts";
const grants = "database/migrations/003-benchmark-and-grants.sql";
const outbox = modulePath + "outbox/relay.ts";
const consumer = "backend/src/workers/consumer.ts";

const auditDenial: Scenario = {
  title: "Change or delete an audit entry",
  problem: "An API bug must not let the application rewrite expense history.",
  explanation: "The endpoint issues both statements as expense_app. SQL Server denies them before the append-only trigger runs.",
  files: [grants, "database/migrations/001-expenses.sql", modulePath + "learning-lab/routes.ts"],
  async run(lab) {
    const { expense } = await lab.draft();
    const before = await lab.evidence(expense.id);
    const id = before.audit[0].id;
    const [update, remove] = await Promise.all(["update", "delete"].map(operation =>
      lab.call<{ sqlError: number }>("/lab/audit/" + operation, { body: { id } })));
    const after = await lab.evidence(expense.id);
    return {
      checks: [check("UPDATE status", 403, update.status), check("DELETE status", 403, remove.status),
        check("SQL permission errors", [229, 229], [update.body.sqlError, remove.body.sqlError]),
        check("Audit history unchanged", true, JSON.stringify(before.audit) === JSON.stringify(after.audit))],
      evidence: after,
    };
  },
};

const concurrency: Scenario[] = [
  {
    title: "Submit the same request ten times",
    problem: "A retry after a timeout may arrive while the original submission is still running.",
    explanation: "A transaction-scoped lock serializes one user, operation, and key. A durable payload hash detects changes, and nine requests replay the committed response.",
    files: [modulePath + "expenses/idempotency.ts", workflow, "database/migrations/001-expenses.sql"],
    async run(lab) {
      const { employee, expense } = await lab.draft();
      const headers = { "Idempotency-Key": crypto.randomUUID() };
      const responses = await Promise.all(Array.from({ length: 10 }, () => lab.change(employee, expense, "submit", headers)));
      const records = await lab.evidence(expense.id);
      const conflict = await lab.change<{ code: string }>(employee, { ...expense, version: records.expense.version }, "submit", headers);
      return {
        checks: [check("Successful responses", 10, responses.filter(response => response.ok).length),
          check("Replayed responses", 9, responses.filter(response => response.replayed).length),
          check("Submission audit rows", 1, records.audit.filter(row => row.toStatus === "PENDING_APPROVAL").length),
          check("Same key with changed body", "IDEMPOTENCY_CONFLICT", conflict.body.code)],
        evidence: records,
      };
    },
  },
  {
    title: "Approve concurrently from two manager sessions",
    problem: "Two open screens can both show the same valid request.",
    explanation: "Both sessions belong to the assigned manager. Only one UPDATE can match the original ROWVERSION and state predicate.",
    files: [workflow, scope, "database/migrations/001-expenses.sql"],
    async run(lab) {
      const { expense } = await lab.pending();
      const managers = await Promise.all([lab.signIn("managerA"), lab.signIn("managerA", true)]);
      const responses = await Promise.all(managers.map(manager => lab.change(manager, expense, "approve")));
      const records = await lab.evidence(expense.id);
      return {
        checks: [check("HTTP statuses", [200, 409], responses.map(response => response.status).sort()),
          check("Approval audit rows", 1, records.audit.filter(row => row.toStatus === "APPROVED").length),
          check("Approval outbox rows", 1, records.outbox.length)],
        evidence: records, correlationId: responses.find(response => response.ok)?.correlationId ?? undefined,
      };
    },
  },
  {
    title: "Inject an error before commit",
    problem: "A failure after inserting the audit and outbox rows could leave records that disagree.",
    explanation: "The test throws after all writes. SQL Server rolls back the expense update, audit insert, and outbox insert together.",
    files: [workflow, "backend/src/database/sql.ts"],
    async run(lab) {
      const { expense } = await lab.pending();
      const manager = await lab.signIn("managerA");
      const failed = await lab.change<{ code: string }>(manager, expense, "approve", { "X-Lab-Rollback": "true" });
      const records = await lab.evidence(expense.id);
      return {
        checks: [check("Injected API error", "LAB_ROLLBACK", failed.body.code), check("Status", expense.status, records.expense.status),
          check("ROWVERSION", expense.version, records.expense.version), check("Outbox rows", 0, records.outbox.length),
          check("Approval audit rows", 0, records.audit.filter(row => row.toStatus === "APPROVED").length)], evidence: records,
      };
    },
  },
  {
    title: "Attempt an invalid transition",
    problem: "A valid employee and fresh version can still request an action that breaks the workflow.",
    explanation: "The state machine returns HTTP 409 and the write transaction never changes the row.",
    files: [modulePath + "expenses/model.ts", workflow],
    async run(lab) {
      const { employee, expense } = await lab.pending();
      const result = await lab.change<{ code: string }>(employee, expense, "submit");
      const records = await lab.evidence(expense.id);
      return { checks: [check("Error code", "INVALID_TRANSITION", result.body.code),
        check("Unchanged version", expense.version, records.expense.version)], evidence: records };
    },
  },
  auditDenial,
];

const failed = (result: EventEvidence) => result.deadLetters.length > 0;
const completed = (result: EventEvidence) => result.jobs[0]?.state === "completed";

const asyncProcessing: Scenario[] = [
  {
    title: "Force email failure and inspect retries",
    problem: "An SMTP outage can persist after the synchronous request has succeeded.",
    explanation: "BullMQ applies exponential backoff with jitter. The relay records the retained terminal failure in SQL after four attempts.",
    files: ["backend/src/queues/expense-queue.ts", consumer, modulePath + "outbox/dead-letters.ts"],
    async run(lab) {
      const { eventIds: [id] } = await lab.createEvents({ forceFailure: true });
      const retry = await until(() => lab.event(id), result => result.jobs[0]?.state === "delayed");
      const terminal = await until(() => lab.event(id), failed);
      return { checks: [check("First observed state", "delayed", retry.jobs[0]?.state),
        check("Next retry time exposed", true, Boolean(retry.jobs[0]?.nextRetryAt)),
        check("Attempts used", 4, terminal.jobs[0]?.attemptsMade), check("Dead letters", 1, terminal.deadLetters.length)],
      evidence: { retry, terminal } };
    },
  },
  {
    title: "Stop and restart the worker",
    problem: "A consumer can be unavailable while the publisher keeps accepting work.",
    explanation: "The supervisor drains and closes its BullMQ Worker, then opens a new worker on restart. Redis retains jobs between them.",
    files: ["backend/src/workers/worker.ts", outbox],
    async run(lab) {
      await lab.workerCommand("stopped");
      try {
        const stopped = await until(lab.worker, result => result.state === "stopped");
        const { eventIds: [id] } = await lab.createEvents();
        const waiting = await until(() => lab.event(id), result => result.jobs[0]?.state === "waiting");
        await lab.workerCommand("running");
        const after = await until(() => lab.event(id), completed);
        return { checks: [check("Worker stopped", "stopped", stopped.state), check("During outage", "waiting", waiting.jobs[0]?.state),
          check("After restart", "completed", after.jobs[0]?.state)], evidence: { stopped, waiting, after } };
      } finally { await lab.workerCommand("running"); }
    },
  },
  {
    title: "Publish the same event multiple times",
    problem: "At-least-once delivery can run a completed event again.",
    explanation: "The same job ID is deduplicated by BullMQ. Two additional job IDs reach the consumer and are skipped by the SQL receipt.",
    files: [modulePath + "learning-lab/async-controls.ts", consumer],
    async run(lab) {
      const { eventIds: [id] } = await lab.createEvents();
      await until(() => lab.event(id), value => Boolean(value.event.publishedAt));
      await lab.call("/lab/events/" + id + "/duplicate", { method: "POST" });
      const records = await until(() => lab.event(id), value =>
        value.jobs.length === 3 && value.jobs.every(job => job.state === "completed"));
      return { checks: [check("Processing receipts", 1, records.processed.length), check("Job results",
        ["duplicate", "duplicate", "sent"], records.jobs.map(job => job.result?.outcome).sort())], evidence: records };
    },
  },
  {
    title: "Crash the relay after publishing",
    problem: "The relay may die between enqueueing a message and marking the outbox row.",
    explanation: "The relay exits after Redis accepts the job. Compose restarts it and the same job ID lets it safely recover the pending SQL row.",
    files: [outbox, "docker-compose.yml", "backend/src/queues/expense-queue.ts"],
    async run(lab) {
      const { eventIds: [id], correlationId } = await lab.createEvents({ crash: true });
      const records = await until(() => lab.event(id), value => Boolean(value.event.publishedAt) && completed(value));
      const trace = await lab.trace(correlationId);
      return { checks: [check("Crash observed", true, trace.entries.some(entry => entry.outcome === "crashed-before-mark")),
        check("Final queue state", "completed", records.jobs[0]?.state), check("SQL receipts", 1, records.processed.length)],
      evidence: { records, trace }, correlationId };
    },
  },
  {
    title: "Replay a failed event",
    problem: "A terminal error usually requires an operator to correct the cause and retry.",
    explanation: "A SQL dead-letter ID determines the replay job ID. The lab replay removes the injected failure and preserves the original failed job for inspection.",
    files: [modulePath + "outbox/dead-letters.ts", "backend/src/workers/email.ts", consumer],
    async run(lab) {
      const { eventIds: [id] } = await lab.createEvents({ forceFailure: true });
      const terminal = await until(() => lab.event(id), failed);
      const letter = terminal.deadLetters[0];
      if (!letter) return { checks: [check("Dead letters", 1, 0)], evidence: terminal };
      const { jobId } = await lab.replay(letter.id);
      const records = await until(() => lab.event(id), value => value.jobs.some(job => job.id === jobId && job.state === "completed"));
      return { checks: [check("Original failed job preserved", "failed", records.jobs[0]?.state),
        check("Replay result", "sent", records.jobs.find(job => job.id === jobId)?.result?.outcome),
        check("SQL processing receipts", 1, records.processed.length)], evidence: records };
    },
  },
  {
    title: "Queue a batch of 100 jobs",
    problem: "A sudden burst can build a backlog even when each job is inexpensive.",
    explanation: "The API writes one durable batch. The relay publishes it and the worker drains it with limited concurrency.",
    files: [modulePath + "learning-lab/async-controls.ts", outbox, "backend/src/workers/worker.ts"],
    async run(lab) {
      const before = await lab.get("/metrics");
      const { eventIds, correlationId } = await lab.createEvents({ count: 100 });
      const during = await lab.get("/metrics");
      const trace = await until(() => lab.trace(correlationId), value => value.outbox.filter(event => event.processedAt).length === 100, 75_000);
      const after = await lab.get("/metrics");
      return { checks: [check("Events accepted", 100, eventIds.length),
        check("Persisted processing receipts", 100, trace.outbox.filter(event => event.processedAt).length)],
      evidence: { before, during, after, outbox: trace.outbox }, correlationId };
    },
  },
];

const authorization: Scenario[] = [
  {
    title: "Read an expense owned by another employee",
    problem: "Knowing a record ID must not grant access to it.",
    explanation: "The API derives the user ID from the verified session. The SQL query filters by employee_id and returns 404 when outside scope.",
    files: [scope, modulePath + "auth/routes.ts", modulePath + "auth/session.ts"],
    async run(lab) {
      const { expense } = await lab.draft("employeeB");
      const a = await lab.signIn("employeeA");
      const b = await lab.signIn("employeeB");
      const own = await lab.call("/expenses/" + expense.id, { token: b.token });
      const outside = await lab.call("/expenses/" + expense.id, { token: a.token });
      return { checks: [check("Employee B", 200, own.status), check("Employee A", 404, outside.status)], evidence: await lab.evidence(expense.id) };
    },
  },
  {
    title: "Approve an expense assigned to another manager",
    problem: "A Manager role alone must not authorize approval of every claim.",
    explanation: "Manager A's scope requires their assignment ID. Manager B can approve this request using the same version.",
    files: [workflow, scope],
    async run(lab) {
      const { expense } = await lab.pending("employeeB");
      const unauthorized = await lab.change(await lab.signIn("managerA"), expense, "approve");
      const authorized = await lab.change(await lab.signIn("managerB"), expense, "approve");
      return { checks: [check("Manager A", 404, unauthorized.status), check("Manager B", 200, authorized.status)], evidence: await lab.evidence(expense.id) };
    },
  },
  {
    title: "Call the Finance payment endpoint as an employee",
    problem: "A user can call an endpoint directly even when their UI hides the payment button.",
    explanation: "The workflow checks the current role read from SQL before it attempts the payment transaction.",
    files: [workflow, modulePath + "auth/routes.ts"],
    async run(lab) {
      const { employee, expense } = await lab.pending();
      const approval = await lab.change(await lab.signIn("managerA"), expense, "approve");
      const denied = await lab.change(employee, approval.body, "pay");
      const records = await lab.evidence(expense.id);
      return { checks: [check("Employee payment attempt", 403, denied.status), check("Status", "APPROVED", records.expense.status)], evidence: records };
    },
  },
  {
    title: "Send an invalid and an expired JWT",
    problem: "A bearer token may be malformed, forged, or expired.",
    explanation: "The API validates signature, expiry, issuer, and audience before loading any actor record.",
    files: [modulePath + "auth/session.ts", modulePath + "auth/routes.ts"],
    async run(lab) {
      const bad = await lab.call("/auth/me", { token: "invalid.token.value" });
      const expired = await lab.call<{ token: string }>("/lab/expired-session", { method: "POST" });
      const rejected = await lab.call("/auth/me", { token: expired.body.token });
      return { checks: [check("Invalid JWT", 401, bad.status), check("Expired JWT", 401, rejected.status)],
        evidence: { actorLookup: "Rejected before reading the users table", tokenValues: "Redacted in request evidence" } };
    },
  },
  auditDenial,
];

type QueryComparison = {
  labels: string[];
  equivalentRows: boolean;
  variants: { durationMs: number; logicalReads: number | null; rowCount: number }[];
};
const benchmark = modulePath + "learning-lab/performance.ts";

function queryScenario(kind: "index" | "sargable" | "pagination", title: string, problem: string, explanation: string): Scenario {
  return {
    title, problem, explanation, files: [benchmark, "database/benchmark-plans.sql", "database/seeds/002-benchmark.sql"],
    async run(lab) {
      const result = await lab.get<QueryComparison>("/lab/performance/" + kind);
      return { checks: [check("Same rows and ordering", true, result.equivalentRows),
        check("Both measured IO counters", true, result.variants.every(variant => typeof variant.logicalReads === "number"))],
      evidence: result,
      measurements: {
        columns: ["Query", "Duration (ms)", "Logical reads", "Rows"],
        rows: result.variants.map((value, index) =>
          [result.labels[index], value.durationMs.toFixed(2), value.logicalReads, value.rowCount]),
      } };
    },
  };
}

const performance: Scenario[] = [
  queryScenario("index", "Compare a composite index with a table scan",
    "Filtering and sorting may require reading far more pages than the result contains.",
    "Compare a forced base scan and the optimizer's regular query on the same isolated 100,000-row table."),
  queryScenario("sargable", "Compare a date range with DATEDIFF",
    "Applying a function to a filtered column can prevent an efficient index seek.",
    "Both variants use the same day and department. Compare SQL Server's logical reads and measured request duration."),
  queryScenario("pagination", "Compare OFFSET and keyset pagination",
    "Deep OFFSET pages can scan many rows before returning one page.",
    "The lab picks the same starting point and sorts by submitted_at DESC, id DESC. The lab looks up the anchor before timing the page queries."),
  {
    title: "Compare buffered and streaming CSV export",
    problem: "Materializing all rows and CSV text can cause short-lived memory spikes.",
    explanation: "Both variants generate the same CSV bytes. The streaming pipeline propagates backpressure through the SQL driver.",
    files: [benchmark, modulePath + "exports/csv.ts", modulePath + "exports/service.ts"],
    async run(lab) {
      const result = await lab.get<{ variants: {
        mode: string; rowCount: number; bytes: number; durationMs: number;
        beforeHeap: number; sampledPeakHeap: number; beforeRss: number; sampledPeakRss: number;
      }[] }>("/lab/performance/export");
      return { checks: [check("Rows consumed by each strategy", [100000, 100000], result.variants.map(row => row.rowCount)),
        check("Equal output byte counts", true, result.variants[0].bytes === result.variants[1].bytes)], evidence: result,
      measurements: {
        columns: ["Strategy", "Duration (ms)", "Rows", "CSV bytes", "Peak heap increase (MiB)", "Peak RSS increase (MiB)"],
        rows: result.variants.map(value => [
          value.mode, value.durationMs.toFixed(2), value.rowCount, value.bytes,
          ((value.sampledPeakHeap - value.beforeHeap) / 1024 ** 2).toFixed(2),
          ((value.sampledPeakRss - value.beforeRss) / 1024 ** 2).toFixed(2),
        ]),
      } };
    },
  },
  {
    title: "Reuse or recreate SQL connections",
    problem: "Starting a fresh SQL connection for each request repeats network handshakes and authentication.",
    explanation: "Five real reads on the shared pool are compared with five using fresh connections. Network, emulator, and cache conditions can change the timings.",
    files: [benchmark, "backend/src/database/sql.ts"],
    async run(lab) {
      const result = await lab.get<{ reusedMs: number[]; freshMs: number[] }>("/lab/performance/pool");
      return { checks: [check("Measurements per variant", [5, 5], [result.reusedMs.length, result.freshMs.length])], evidence: result,
        measurements: {
          columns: ["Sample", "Reused connection (ms)", "Fresh connection (ms)"],
          rows: result.reusedMs.map((value, index) => [index + 1, value.toFixed(2), result.freshMs[index].toFixed(2)]),
        } };
    },
  },
];

const observability: Scenario[] = [
  {
    title: "Trace an approval that succeeds while email fails",
    problem: "An HTTP 200 on the approval endpoint cannot tell you whether SMTP delivered the message.",
    explanation: "A correlation ID links the API, approval audit, outbox, broker job, and worker attempts. The lab waits for the durable dead letter.",
    files: ["backend/src/observability/trace.ts", "backend/src/observability/metrics.ts", workflow, consumer],
    async run(lab) {
      const { expense } = await lab.pending();
      const result = await lab.change<Expense>(await lab.signIn("managerA"), expense, "approve", { "X-Lab-Fail-Email": "true" });
      const records = await lab.evidence(expense.id);
      const event = await until(() => lab.event(records.outbox[0].id), failed);
      const correlationId = result.correlationId ?? "";
      const trace = await lab.trace(correlationId);
      return { checks: [check("Approval HTTP", 200, result.status), check("Expense status", "APPROVED", records.expense.status),
        check("Email dead letters", 1, event.deadLetters.length),
        check("Worker failure trace", true, trace.entries.some(entry => entry.component === "worker" && entry.outcome === "failed"))],
      evidence: { records, event, trace }, correlationId };
    },
  },
];

export const modules = [
  { title: "Concurrency", scenarios: concurrency },
  { title: "Async processing", scenarios: asyncProcessing },
  { title: "Authorization", scenarios: authorization },
  { title: "Database performance", scenarios: performance },
  { title: "Observability", scenarios: observability },
];
