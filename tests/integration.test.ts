import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { env } from "../backend/src/config/env";

const api = request(process.env.API_URL ?? "http://127.0.0.1:4000");
type Session = { token: string; user: { id: number } };
type Expense = { id: string; version: string; status: string; title: string };
type Job = { id: string; state: string; attemptsMade: number; nextRetryAt: string | null; result?: { outcome: string } };
let employeeA: Session;
let employeeB: Session;
let managerA: Session;
let managerB: Session;
let finance: Session;
let admin: Session;

const bearer = (session: Session) => "Bearer " + session.token;
const read = (path: string, session = admin) => api.get(path).set("Authorization", bearer(session));
const write = (path: string, session = admin) => api.post(path).set("Authorization", bearer(session));

async function login(email: string): Promise<Session> {
  const { body } = await api.post("/api/auth/login").send({ email, password: env.DEMO_PASSWORD }).expect(200);
  return body;
}

async function draft(session = employeeA, title = "Integration expense"): Promise<Expense> {
  return (await write("/api/expenses", session).set("Idempotency-Key", randomUUID()).send({
    title, items: [{ description: "Travel", amount: "0.10" }, { description: "Train", amount: "0.20" }],
  }).expect(201)).body;
}

function transition(expense: Expense, action: string, session: Session, key = randomUUID() as string) {
  return write("/api/expenses/" + expense.id + "/" + action, session)
    .set("Idempotency-Key", key).send({ version: expense.version });
}

async function pending(session = employeeA) {
  return (await transition(await draft(session), "submit", session).expect(200)).body as Expense;
}

const evidence = (id: string) => read("/api/lab/evidence/" + id).expect(200).then(response => response.body);
const eventEvidence = (id: string) => read("/api/lab/events/" + id).expect(200).then(response => response.body);

async function until<T>(inspect: () => Promise<T>, complete: (value: T) => boolean, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let current: T;
  do {
    current = await inspect();
    if (complete(current)) return current;
    await delay(300);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for observed state: " + JSON.stringify(current));
}

beforeAll(async () => {
  await api.get("/health/ready").expect(200);
  [employeeA, employeeB, managerA, managerB, finance, admin] = await Promise.all([
    login("employee.a@example.test"), login("employee.b@example.test"),
    login("manager.a@example.test"), login("manager.b@example.test"),
    login("finance@example.test"), login("admin@example.test"),
  ]);
}, 15_000);

describe("SQL transactions and access scope", () => {
  it("serializes 10 concurrent submissions, preserves decimal strings, and detects key conflicts", async () => {
    const expense = await draft();
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 10 }, () => transition(expense, "submit", employeeA, key)));
    expect(responses.map(response => response.status)).toEqual(Array(10).fill(200));
    expect(responses.filter(response => response.headers["idempotency-replayed"] === "false")).toHaveLength(1);
    expect(responses.map(response => response.body.version)).toEqual(Array(10).fill(responses[0].body.version));
    const records = await evidence(expense.id);
    expect(records.expense.total).toBe("0.30");
    expect(records.audit.filter((row: { toStatus: string }) => row.toStatus === "PENDING_APPROVAL")).toHaveLength(1);
    expect(records.idempotency.map((row: { operation: string }) => row.operation)).toEqual(["create", "submit"]);
    const conflict = await transition(responses[0].body, "submit", employeeA, key).expect(409);
    expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("allows exactly one of two authorized manager sessions to approve", async () => {
    const expense = await pending();
    const secondSession = await login("manager.a@example.test");
    const [first, second] = await Promise.all([
      transition(expense, "approve", managerA), transition(expense, "approve", secondSession),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect([first, second].find(response => response.status === 409)?.body.code).toBe("STALE_VERSION");
    const records = await evidence(expense.id);
    expect(records.audit.filter((row: { toStatus: string }) => row.toStatus === "APPROVED")).toHaveLength(1);
    expect(records.outbox).toHaveLength(1);
    const approved = [first, second].find(response => response.status === 200)?.body;
    await transition(approved, "pay", finance).expect(200);
    expect((await evidence(expense.id)).expense.status).toBe("PAID");
  });

  it("rolls back the expense, audit, and outbox together when the commit is interrupted", async () => {
    const expense = await pending();
    const failed = await transition(expense, "approve", managerA).set("X-Lab-Rollback", "true").expect(500);
    expect(failed.body.code).toBe("LAB_ROLLBACK");
    const records = await evidence(expense.id);
    expect(records.expense.version).toBe(expense.version);
    expect(records.expense.status).toBe("PENDING_APPROVAL");
    expect(records.audit.map((row: { toStatus: string }) => row.toStatus)).toEqual(["PENDING_APPROVAL", "DRAFT"]);
    expect(records.outbox).toHaveLength(0);
  });

  it("rejects invalid state changes and permits a different request to be rejected", async () => {
    const expense = await pending();
    const invalid = await transition(expense, "submit", employeeA).expect(409);
    expect(invalid.body.code).toBe("INVALID_TRANSITION");
    expect((await evidence(expense.id)).expense.version).toBe(expense.version);
    const { body } = await transition(expense, "reject", managerA).expect(200);
    expect(body.status).toBe("REJECTED");
    expect((await evidence(expense.id)).outbox).toHaveLength(0);
  });

  it("uses SQL Server grants to deny audit update and delete", async () => {
    const expense = await draft();
    const original = await evidence(expense.id);
    for (const operation of ["update", "delete"]) {
      const denial = await write("/api/lab/audit/" + operation).send({ id: original.audit[0].id }).expect(403);
      expect(denial.body.sqlError).toBe(229);
    }
    expect((await evidence(expense.id)).audit).toEqual(original.audit);
  });

  it("blocks cross-record and cross-role calls, invalid JWTs, and expired JWTs", async () => {
    const expense = await pending(employeeB);
    await read("/api/expenses/" + expense.id, employeeA).expect(404);
    await transition(expense, "approve", managerA).expect(404);
    await transition(expense, "pay", employeeB).expect(403);
    await read("/api/lab/evidence/" + expense.id, managerB).expect(403);
    await api.get("/api/auth/me").set("Authorization", "Bearer invalid").expect(401);
    const { body } = await write("/api/lab/expired-session").expect(200);
    await api.get("/api/auth/me").set("Authorization", "Bearer " + body.token).expect(401);
  });
});

describe("outbox and background jobs", () => {
  it("keeps an approval committed when email fails, exposes actual retry time, and replays from the dead letter", async () => {
    const expense = await pending();
    const approval = await transition(expense, "approve", managerA).set("X-Lab-Fail-Email", "true").expect(200);
    const correlation = approval.headers["x-correlation-id"];
    const id = (await evidence(expense.id)).outbox[0].id;
    const delayed = await until(() => eventEvidence(id), value => value.jobs.some((job: Job) => job.state === "delayed"));
    expect(new Date(delayed.jobs[0].nextRetryAt).getTime()).toBeGreaterThan(Date.now() - 1000);
    const failure = await until(() => eventEvidence(id), value => value.deadLetters.length > 0);
    expect(failure.jobs[0]).toMatchObject({ state: "failed", attemptsMade: 4 });
    expect(failure.processed).toHaveLength(0);
    expect((await evidence(expense.id)).expense.status).toBe("APPROVED");
    const trace = (await read("/api/lab/trace/" + correlation).expect(200)).body;
    expect(trace.audit[0].toStatus).toBe("APPROVED");
    expect(trace.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ component: "http", status: 200 }),
      expect.objectContaining({ component: "relay", outcome: "marked-published" }),
      expect.objectContaining({ component: "worker", outcome: "failed", attempt: 4 }),
    ]));
    const replay = await write("/api/lab/dead-letters/" + failure.deadLetters[0].id + "/replay").expect(202);
    const processed = await until(() => eventEvidence(id), value => value.processed.length === 1 &&
      value.jobs.some((job: Job) => job.id === replay.body.jobId && job.state === "completed"));
    expect(processed.jobs.find((job: Job) => job.id === replay.body.jobId).result.outcome).toBe("sent");
  }, 40_000);

  it("recovers when the relay exits after enqueue and skips two extra deliveries", async () => {
    const { body } = await write("/api/lab/events").send({ crash: true }).expect(202);
    const id = body.eventIds[0];
    await until(() => eventEvidence(id), value => value.event.publishedAt && value.jobs[0]?.state === "completed");
    const trace = (await read("/api/lab/trace/" + body.correlationId).expect(200)).body;
    expect(trace.entries.filter((entry: { outcome: string }) => entry.outcome === "crashed-before-mark")).toHaveLength(1);
    await write("/api/lab/events/" + id + "/duplicate").expect(202);
    const result = await until(() => eventEvidence(id),
      value => value.jobs.length === 3 && value.jobs.every((job: Job) => job.state === "completed"));
    expect(result.processed).toHaveLength(1);
    expect(result.jobs.map((job: Job) => job.result?.outcome).sort()).toEqual(["duplicate", "duplicate", "sent"]);
  }, 40_000);

  it("shows waiting jobs while the consumer is stopped and processes them after restart", async () => {
    const worker = () => read("/api/lab/worker").expect(200).then(response => response.body);
    await write("/api/lab/worker").send({ state: "stopped" }).expect(202);
    try {
      await until(worker, value => value.state === "stopped");
      const { body } = await write("/api/lab/events").send({ count: 3 }).expect(202);
      await Promise.all(body.eventIds.map((id: string) => until(() => eventEvidence(id),
        value => value.jobs[0]?.state === "waiting")));
      const metrics = (await read("/api/metrics").expect(200)).body;
      expect(metrics.queueBacklog).toBeGreaterThanOrEqual(3);
      expect(metrics.workerState).toBe("stopped");
      await write("/api/lab/worker").send({ state: "running" }).expect(202);
      await until(worker, value => value.state === "running");
      await Promise.all(body.eventIds.map((id: string) => until(() => eventEvidence(id),
        value => value.jobs[0]?.state === "completed")));
    } finally {
      await write("/api/lab/worker").send({ state: "running" }).expect(202);
    }
  }, 40_000);

  it("streams a scoped CSV and rejects another user's download", async () => {
    const own = await draft(employeeA, "=Formula Title");
    const other = await draft(employeeB, "Different owner " + randomUUID());
    const queued = (await write("/api/exports", employeeA).expect(202)).body;
    const reportPath = "/api/exports/" + queued.id + "/download";
    await read(reportPath, employeeB).expect(404);
    await until(() => read("/api/exports", employeeA).expect(200).then(response => response.body),
      rows => rows.some((row: { id: string; status: string }) => row.id === queued.id && row.status === "COMPLETE"));
    const csv = await read(reportPath, employeeA).expect("Content-Type", /text\/csv/).expect(200);
    expect(csv.text).toContain(own.id);
    expect(csv.text).toContain('"\'=Formula Title"');
    expect(csv.text).not.toContain(other.title);
  }, 40_000);
});

describe("observed performance and local dashboards", () => {
  it("compares equivalent SQL rows from the seeded table, reads the IO counters, and walks a stable cursor", async () => {
    for (const kind of ["index", "sargable", "pagination"]) {
      const result = (await read("/api/lab/performance/" + kind).expect(200)).body;
      expect(result.equivalentRows).toBe(true);
      expect(result.variants[0].rowCount).toBeGreaterThan(0);
      for (const measure of result.variants) expect(measure.logicalReads).toBeGreaterThan(0);
    }
    const first = (await read("/api/lab/performance/page").expect(200)).body;
    const next = (await read("/api/lab/performance/page").query({ cursor: first.nextCursor }).expect(200)).body;
    expect(new Set([...first.rows, ...next.rows].map(row => row.id)).size).toBe(60);
  }, 15_000);

  it("measures both export strategies on 100,000 rows and compares live pool timings", async () => {
    const { body } = await read("/api/lab/performance/export").expect(200);
    expect(body.variants.map((variant: { rowCount: number }) => variant.rowCount)).toEqual([100000, 100000]);
    expect(body.variants[0].bytes).toBe(body.variants[1].bytes);
    expect(body.variants[1].sampledPeakHeap).toBeGreaterThan(0);
    const comparison = (await read("/api/lab/performance/pool").expect(200)).body;
    expect(comparison.reusedMs).toHaveLength(5);
    expect(comparison.freshMs).toHaveLength(5);
  }, 45_000);

  it("serves Swagger, Bull Board, and populated metrics", async () => {
    await api.get("/docs/").expect(200);
    await api.get("/queues/").expect(200);
    const { body } = await read("/api/metrics").expect(200);
    expect(body.requestLatencyMs.sampleCount).toBeGreaterThan(0);
    expect(body.workerProcessingMs.sampleCount).toBeGreaterThan(0);
    expect(body.queue.failed).toBeGreaterThan(0);
  });
});
