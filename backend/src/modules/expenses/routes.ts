import { Router, type Request } from "express";
import { env } from "../../config/env";
import { auditRecords } from "../audit/queries";
import { actor } from "../auth/session";
import { expenseStatus, idempotencyKey, newExpense, transitionAction, uuid, versionInput } from "./model";
import { expenseDetail, listExpenses } from "./queries";
import { createExpense, transitionExpense } from "./workflow";

function changeContext(req: Request) {
  return {
    correlationId: req.correlationId,
    rollback: env.LAB_ENABLED && req.get("x-lab-rollback") === "true",
    failEmail: env.LAB_ENABLED && req.get("x-lab-fail-email") === "true",
  };
}

export const expenseRoutes = Router();

expenseRoutes.get("/", async (req, res) => {
  res.json(await listExpenses(actor(req), expenseStatus.optional().parse(req.query.status)));
});

expenseRoutes.get("/:id", async (req, res) => {
  res.json(await expenseDetail(actor(req), uuid.parse(req.params.id)));
});

expenseRoutes.post("/", async (req, res) => {
  const result = await createExpense(
    actor(req, "Employee"), newExpense.parse(req.body), idempotencyKey.parse(req.get("idempotency-key")), changeContext(req),
  );
  res.set("Idempotency-Replayed", String(result.replayed)).status(201).json(result.expense);
});

expenseRoutes.post("/:id/:action", async (req, res) => {
  const action = transitionAction.parse(req.params.action);
  const id = uuid.parse(req.params.id).toLowerCase();
  const { version } = versionInput.parse(req.body);
  const key = action === "submit" ? idempotencyKey.parse(req.get("idempotency-key")) : undefined;
  const result = await transitionExpense(actor(req), id, action, version, changeContext(req), key);
  res.set("Idempotency-Replayed", String(result.replayed)).json(result.expense);
});

export const auditRoutes = Router();

auditRoutes.get("/", async (req, res) => {
  res.json(await auditRecords(actor(req), uuid.optional().parse(req.query.expenseId)));
});
