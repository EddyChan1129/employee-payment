import { Router } from "express";
import sql from "mssql";
import { z } from "zod";
import { env } from "../../config/env";
import { database, inTransaction } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { approvalTrace } from "../../observability/metrics";
import { redis } from "../../queues/connection";
import { workerControlKey, workerHeartbeatKey } from "../../workers/control";
import { auditRecords } from "../audit/queries";
import { actor, signSession } from "../auth/session";
import { uuid } from "../expenses/model";
import { expenseDetail } from "../expenses/queries";
import { replayDeadLetter } from "../outbox/dead-letters";
import { createLabEvents, duplicateEvent, eventEvidence } from "./async-controls";
import { benchmarkPage, compareExport, comparePooling, compareQueries } from "./performance";

export const labRoutes = Router();
labRoutes.use((req, _res, next) => {
  if (!env.LAB_ENABLED) throw new ApiError(404, "NOT_FOUND", "Learning simulations are disabled");
  actor(req, "Admin");
  next();
});

labRoutes.get("/evidence/:id", async (req, res) => {
  const id = uuid.parse(req.params.id);
  const user = actor(req);
  const pool = await database();
  const [expense, audit, keys, outbox] = await Promise.all([
    expenseDetail(user, id), auditRecords(user, id),
    pool.request().input("id", sql.UniqueIdentifier, id).query(`
      SELECT user_id AS userId, operation, request_key AS requestKey, payload_hash AS payloadHash,
        expense_id AS expenseId FROM dbo.idempotency_keys WHERE expense_id = @id ORDER BY operation;
    `),
    pool.request().input("id", sql.UniqueIdentifier, id).query(`
      SELECT LOWER(CONVERT(char(36), id)) AS id, kind, LOWER(CONVERT(char(36), correlation_id)) AS correlationId,
        published_at AS publishedAt FROM dbo.outbox_events WHERE expense_id = @id;
    `),
  ]);
  res.json({ expense, audit, idempotency: keys.recordset, outbox: outbox.recordset });
});

labRoutes.post("/audit/:operation", async (req, res) => {
  const operation = z.enum(["update", "delete"]).parse(req.params.operation);
  const id = z.string().regex(/^\d{1,18}$/).parse(req.body?.id);
  const statement = operation === "update"
    ? "UPDATE dbo.audit_logs SET created_at = SYSUTCDATETIME() WHERE id = @id;"
    : "DELETE FROM dbo.audit_logs WHERE id = @id;";
  try {
    await inTransaction(async transaction => {
      await transaction.request().input("id", sql.BigInt, id).query(statement);
      // This lab must leave history intact even if a learner deliberately misconfigures grants.
      throw new ApiError(500, "AUDIT_GUARD_MISSING", "The mutation was allowed by SQL Server and rolled back");
    });
  } catch (error) {
    if ((error as { number?: number }).number === 229) {
      res.status(403).json({ code: "SQL_PERMISSION_DENIED", sqlError: 229, operation, id });
      return;
    }
    if ((error as { number?: number }).number === 50001) {
      res.status(403).json({ code: "APPEND_ONLY_TRIGGER", sqlError: 50001, operation, id });
      return;
    }
    throw error;
  }
});

labRoutes.post("/expired-session", (req, res) => {
  res.json({ token: signSession(actor(req).id, -60) });
});

labRoutes.post("/events", async (req, res) => {
  const options = z.object({
    count: z.number().int().min(1).max(200).default(1),
    forceFailure: z.boolean().default(false), crash: z.boolean().default(false),
  }).strict().parse(req.body);
  res.status(202).json({ eventIds: await createLabEvents(req.correlationId, options), correlationId: req.correlationId });
});
labRoutes.get("/events/:id", async (req, res) => res.json(await eventEvidence(uuid.parse(req.params.id).toLowerCase())));
labRoutes.post("/events/:id/duplicate", async (req, res) => {
  res.status(202).json({ jobIds: await duplicateEvent(uuid.parse(req.params.id).toLowerCase()) });
});
labRoutes.post("/dead-letters/:id/replay", async (req, res) => {
  const id = z.coerce.number().int().min(1).max(2_147_483_647).parse(req.params.id);
  res.status(202).json(await replayDeadLetter(id));
});
labRoutes.get("/worker", async (_req, res) => {
  res.json({ state: await redis.get(workerHeartbeatKey) ?? "offline" });
});
labRoutes.post("/worker", async (req, res) => {
  const { state } = z.object({ state: z.enum(["stopped", "running"]) }).strict().parse(req.body);
  if (state === "stopped") await redis.set(workerControlKey, state);
  else await redis.del(workerControlKey);
  res.status(202).json({ desiredState: state, state: await redis.get(workerHeartbeatKey) ?? "offline" });
});
labRoutes.get("/performance/page", async (req, res) => {
  res.json(await benchmarkPage(z.string().max(160).optional().parse(req.query.cursor)));
});
labRoutes.get("/performance/:kind", async (req, res) => {
  const kind = z.enum(["index", "sargable", "pagination", "export", "pool"]).parse(req.params.kind);
  if (kind === "export") res.json(await compareExport());
  else if (kind === "pool") res.json(await comparePooling());
  else res.json(await compareQueries(kind));
});
labRoutes.get("/trace/:id", async (req, res) => {
  res.json(await approvalTrace(uuid.parse(req.params.id).toLowerCase()));
});
