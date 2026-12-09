export type Role = "Employee" | "Manager" | "Finance" | "Admin";
export type User = { id: number; email: string; name: string; role: Role };
export type Session = { token: string; user: User };
export type Status = "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "PAID";
export type Expense = { id: string; title: string; status: Status; version: string; total: string; currency: string; createdAt: string };
export type Audit = { id: string; expenseId: string; actorId: number; fromStatus: Status | null; toStatus: Status; correlationId: string; createdAt: string };
export type Report = { id: string; status: "QUEUED" | "COMPLETE" | "FAILED"; rowCount: number | null; createdAt: string };
export type ApiCall = {
  method: string; path: string; body?: unknown; headers: Record<string, string>; status: number; correlationId: string | null;
  requestId: string | null; replayed: boolean; response: unknown;
};

type Options = { token?: string; body?: unknown; method?: string; headers?: Record<string, string>; onCall?: (call: ApiCall) => void };
export type ResponseData<T> = { body: T; status: number; ok: boolean; replayed: boolean; correlationId: string | null };

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, /password|token|authorization/i.test(key) ? "[redacted]" : redact(item)]));
}

export async function api<T>(path: string, options: Options = {}): Promise<ResponseData<T>> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.Authorization = "Bearer " + options.token;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch("/api" + path, {
    method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data: T = await response.json();
  const correlationId = response.headers.get("X-Correlation-ID");
  const replayed = response.headers.get("Idempotency-Replayed") === "true";
  options.onCall?.({
    method, path: "/api" + path, body: redact(options.body),
    headers: redact(headers) as Record<string, string>, status: response.status,
    correlationId, requestId: response.headers.get("X-Request-ID"), replayed, response: redact(data),
  });
  return { body: data, status: response.status, ok: response.ok, replayed, correlationId };
}

export function ok<T>(response: ResponseData<T>) {
  if (response.ok) return response.body;
  const error = response.body as { message?: string };
  throw new Error(error.message ?? "Request failed with HTTP " + response.status);
}

export const accountEmails = {
  employeeA: "employee.a@example.test", employeeB: "employee.b@example.test",
  managerA: "manager.a@example.test", managerB: "manager.b@example.test",
  finance: "finance@example.test", admin: "admin@example.test",
};

export async function login(email: string, password: string, onCall?: Options["onCall"]) {
  return ok(await api<Session>("/auth/login", { body: { email, password }, onCall }));
}

export function formatStatus(status: string) {
  return status.toLowerCase().replaceAll("_", " ");
}

export function formatDate(value: string) {
  return new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
