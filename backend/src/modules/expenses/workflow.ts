import type { Transaction } from "mssql";
import type { z } from "zod";
import { inTransaction } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { appendAudit } from "../audit/queries";
import type { Actor } from "../auth/session";
import { addEvent } from "../outbox/queries";
import { idempotentMutation } from "./idempotency";
import { expenseTotal, transitions, type Action, type newExpense } from "./model";
import { findExpense, insertExpense, updateExpense } from "./queries";

type ChangeContext = { correlationId: string; rollback: boolean; failEmail: boolean };

function simulateRollback(context: ChangeContext) {
  if (context.rollback) throw new ApiError(500, "LAB_ROLLBACK", "Injected error before commit");
}

export function createExpense(user: Actor, input: z.infer<typeof newExpense>, key: string, context: ChangeContext) {
  return idempotentMutation(user.id, "create", key, input, async transaction => {
    if (!user.managerId) throw new ApiError(409, "MANAGER_REQUIRED", "This employee has no assigned manager");
    const expense = await insertExpense(transaction, user, input.title, expenseTotal(input.items), input.items);
    await appendAudit(transaction, expense.id, user.id, null, expense.status, context.correlationId);
    simulateRollback(context);
    return expense;
  });
}

export function transitionExpense(
  user: Actor, id: string, action: Action, version: string, context: ChangeContext, key?: string,
) {
  const transition = transitions[action];
  if (user.role !== transition.role) throw new ApiError(403, "FORBIDDEN", "This role cannot perform that transition");

  const change = async (transaction: Transaction) => {
    const current = await findExpense(transaction.request(), user, id);
    if (current.version !== version) throw new ApiError(409, "STALE_VERSION", "Expense changed. Refresh before trying again.");
    if (current.status !== transition.from) {
      throw new ApiError(409, "INVALID_TRANSITION", "Expense is " + current.status + ". This action requires " + transition.from + ".");
    }
    const updated = await updateExpense(transaction, user, current, version, transition.to);
    await appendAudit(transaction, id, user.id, current.status, updated.status, context.correlationId);
    if (action === "approve") {
      await addEvent(transaction, {
        kind: "approval.email", expenseId: id, correlationId: context.correlationId, forceFailure: context.failEmail,
      });
    }
    simulateRollback(context);
    return updated;
  };

  if (action === "submit" && key) return idempotentMutation(user.id, "submit", key, { id, version }, change);
  return inTransaction(change).then(expense => ({ expense, replayed: false }));
}
