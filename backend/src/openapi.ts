import { z } from "zod";
import { newExpense } from "./modules/expenses/model";

const secured = [{ bearer: [] }];
const body = (schema: object) => ({ required: true, content: { "application/json": { schema } } });
const json = { type: "object", additionalProperties: true };
const string = { type: "string" };
const uuid = { type: "string", format: "uuid" };
const statuses = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "PAID"];
const path = (name: string, schema: object = uuid) => ({ in: "path", name, required: true, schema });
const query = (name: string, schema: object = string) => ({ in: "query", name, schema });
const header = (name: string, description: string) => ({ in: "header", name, required: true, description, schema: string });
const idempotency = header("Idempotency-Key", "Scope: authenticated user and operation. Reuse only with the original body.");
const expense = { $ref: "#/components/schemas/Expense" };
const errors = {
  400: { description: "Validation error" },
  401: { description: "Session missing, invalid, or expired" },
  403: { description: "Role or SQL permission denied" },
  404: { description: "Resource outside the caller’s scope, or unavailable" },
  409: { description: "Stale version, invalid transition, key conflict, or report pending" },
  500: { description: "Internal error or requested local rollback" },
};

function operation(summary: string, options: {
  public?: boolean; status?: number; schemas?: object; input?: object; parameters?: object[]; csv?: boolean;
} = {}) {
  const status = options.status ?? 200;
  const content = options.csv ? { "text/csv": { schema: { type: "string", format: "binary" } } }
    : { "application/json": { schema: options.schemas ?? json } };
  return {
    summary,
    security: options.public ? [] : secured,
    ...(options.parameters && { parameters: options.parameters }),
    ...(options.input && { requestBody: body(options.input) }),
    responses: { ...errors, [status]: { description: "Success", content } },
  };
}

function transition(action: string, role: string) {
  const parameters: object[] = [path("id")];
  if (action === "Submit") parameters.push(idempotency);
  return operation(action + " expense · " + role, {
    parameters, schemas: expense,
    input: { type: "object", required: ["version"], properties: { version: { type: "string", pattern: "^[a-fA-F0-9]{16}$" } } },
  });
}

export const openApi = {
  openapi: "3.1.0",
  info: {
    title: "Expense Reimbursement Lab",
    version: "1.0.0",
    description: "All business routes use JWT and server-side role and record authorization. Local simulations require Admin.",
  },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Expense: {
        type: "object",
        properties: {
          id: uuid, employeeId: { type: "integer" }, managerId: { type: "integer" }, title: string,
          status: { type: "string", enum: statuses }, currency: { const: "HKD" },
          total: { type: "string", example: "28.50" }, version: { type: "string", example: "00000000000007d0" },
          createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
  paths: {
    "/health/live": { get: operation("Liveness", { public: true }) },
    "/health/ready": { get: operation("SQL and Redis readiness", { public: true }) },
    "/api/auth/login": { post: operation("Sign in to obtain a bearer token", { public: true, input: {
      type: "object", required: ["email", "password"],
      properties: { email: { type: "string", format: "email" }, password: { type: "string", format: "password" } },
    } }) },
    "/api/auth/me": { get: operation("Get the signed-in user") },
    "/api/settings": { get: operation("Read the local lab setting") },
    "/api/expenses": {
      get: operation("List up to 100 expenses in your scope", {
        parameters: [query("status", { type: "string", enum: statuses })], schemas: { type: "array", items: expense },
      }),
      post: operation("Create a draft · Employee", { status: 201, parameters: [idempotency], input: z.toJSONSchema(newExpense), schemas: expense }),
    },
    "/api/expenses/{id}": { get: operation("Read an expense and its items", { parameters: [path("id")], schemas: expense }) },
    "/api/expenses/{id}/submit": { post: transition("Submit", "Employee") },
    "/api/expenses/{id}/approve": { post: transition("Approve", "Manager") },
    "/api/expenses/{id}/reject": { post: transition("Reject", "Manager") },
    "/api/expenses/{id}/pay": { post: transition("Pay", "Finance") },
    "/api/audit": { get: operation("Read scoped audit history", { parameters: [query("expenseId", uuid)] }) },
    "/api/exports": { get: operation("List your report jobs"), post: operation("Request a background CSV export", { status: 202 }) },
    "/api/exports/{id}/download": { get: operation("Download your completed CSV", { parameters: [path("id")], csv: true }) },
    "/api/metrics": { get: operation("Read live latency and backlog metrics · Admin") },
    "/api/lab/evidence/{id}": { get: operation("Inspect an expense transaction", { parameters: [path("id")] }) },
    "/api/lab/audit/{operation}": { post: operation("Verify the database denies audit mutation", {
      parameters: [path("operation", { enum: ["update", "delete"] })],
      input: { type: "object", required: ["id"], properties: { id: string } },
    }) },
    "/api/lab/expired-session": { post: operation("Generate an expired demo JWT") },
    "/api/lab/events": { post: operation("Create lab email events", { status: 202, input: {
      type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 200 },
        forceFailure: { type: "boolean" }, crash: { type: "boolean" } },
    } }) },
    "/api/lab/events/{id}": { get: operation("Inspect SQL and BullMQ processing state", { parameters: [path("id")] }) },
    "/api/lab/events/{id}/duplicate": { post: operation("Publish duplicate queue deliveries", { status: 202, parameters: [path("id")] }) },
    "/api/lab/dead-letters/{id}/replay": { post: operation("Replay a terminal failure", { status: 202, parameters: [path("id", { type: "integer" })] }) },
    "/api/lab/worker": {
      get: operation("Read the worker heartbeat"),
      post: operation("Stop or restart the BullMQ worker", { status: 202, input: {
        type: "object", required: ["state"], properties: { state: { type: "string", enum: ["stopped", "running"] } },
      } }),
    },
    "/api/lab/performance/page": { get: operation("Fetch a keyset page", { parameters: [query("cursor")] }) },
    "/api/lab/performance/{kind}": { get: operation("Measure database and export variants", {
      parameters: [path("kind", { type: "string", enum: ["index", "sargable", "pagination", "export", "pool"] })],
    }) },
    "/api/lab/trace/{id}": { get: operation("Trace a correlation ID across HTTP, SQL, and queue processing", { parameters: [path("id")] }) },
  },
};
