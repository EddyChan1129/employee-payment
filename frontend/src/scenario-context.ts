import { accountEmails, api, login, ok, type ApiCall, type Expense, type Session } from "./client";

export type Evidence = {
  expense: Expense;
  audit: { id: string; toStatus: string }[];
  idempotency: { operation: string }[];
  outbox: { id: string }[];
};
export type Job = { id: string; state: string; attemptsMade: number; nextRetryAt: string | null; result?: { outcome: string } };
export type EventEvidence = {
  event: { publishedAt: string | null };
  jobs: Job[];
  deadLetters: { id: number }[];
  processed: unknown[];
};
type Trace = {
  entries: { component: string; outcome: string; status?: number }[];
  audit: unknown[];
  outbox: { id: string; processedAt: string | null }[];
};

export function createScenarioContext(admin: Session, password: string, onCall: (call: ApiCall) => void) {
  const sessions = new Map<string, Promise<Session>>();
  function signIn(account: keyof typeof accountEmails, fresh = false) {
    if (!password) throw new Error("Enter the demo account password to run a scenario that uses multiple accounts.");
    if (fresh) return login(accountEmails[account], password, onCall);
    const session = sessions.get(account) ?? login(accountEmails[account], password, onCall);
    sessions.set(account, session);
    return session;
  }
  function call<T>(path: string, options: Parameters<typeof api>[1] = {}) {
    return api<T>(path, { token: admin.token, onCall, ...options });
  }
  function get<T>(path: string) { return call<T>(path).then(ok); }
  async function draft(account: "employeeA" | "employeeB" = "employeeA") {
    const employee = await signIn(account);
    const expense = ok(await call<Expense>("/expenses", {
      token: employee.token, headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { title: "Learning Lab · " + new Date().toISOString(), items: [
        { description: "Travel", amount: "0.10" }, { description: "Luggage", amount: "0.20" },
      ] },
    }));
    return { employee, expense };
  }
  function change<T = Expense>(session: Session, expense: Expense, action: string, headers?: Record<string, string>) {
    return call<T>("/expenses/" + expense.id + "/" + action, {
      token: session.token, body: { version: expense.version }, headers: { "Idempotency-Key": crypto.randomUUID(), ...headers },
    });
  }
  async function pending(account?: "employeeA" | "employeeB") {
    const { employee, expense } = await draft(account);
    return { employee, expense: ok(await change(employee, expense, "submit")) };
  }
  const evidence = (id: string) => get<Evidence>("/lab/evidence/" + id);
  const event = (id: string) => get<EventEvidence>("/lab/events/" + id);
  const trace = (id: string) => get<Trace>("/lab/trace/" + id);
  const worker = () => get<{ state: string }>("/lab/worker");
  const workerCommand = (state: "stopped" | "running") => call("/lab/worker", { body: { state } }).then(ok);
  const createEvents = (options: { count?: number; forceFailure?: boolean; crash?: boolean } = {}) =>
    call<{ eventIds: string[]; correlationId: string }>("/lab/events", { body: options }).then(ok);
  const replay = (id: number) => call<{ jobId: string }>("/lab/dead-letters/" + id + "/replay", { method: "POST" }).then(ok);
  return { call, get, signIn, draft, change, pending, evidence, event, createEvents, worker, workerCommand, trace, replay };
}

export type ScenarioContext = ReturnType<typeof createScenarioContext>;

export async function until<T>(inspect: () => Promise<T>, completed: (value: T) => boolean, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  let value: T;
  do {
    value = await inspect();
    if (completed(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 425));
  } while (Date.now() < deadline);
  return value;
}
