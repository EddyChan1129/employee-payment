import sql, { type Transaction } from "mssql";
import { database } from "../../database/sql";
import type { Actor } from "../auth/session";
import type { ExpenseStatus } from "../expenses/model";
import { expenseScope } from "../expenses/queries";

export async function appendAudit(
  transaction: Transaction, expenseId: string, userId: number,
  from: ExpenseStatus | null, to: ExpenseStatus, correlationId: string,
) {
  await transaction.request().input("expense", sql.UniqueIdentifier, expenseId)
    .input("actor", sql.Int, userId).input("from", sql.VarChar(20), from)
    .input("to", sql.VarChar(20), to).input("correlation", sql.UniqueIdentifier, correlationId)
    .query(`INSERT dbo.audit_logs (expense_id, actor_id, from_status, to_status, correlation_id)
      VALUES (@expense, @actor, @from, @to, @correlation);`);
}

export async function auditRecords(user: Actor, expenseId?: string) {
  const request = (await database()).request().input("expense", sql.UniqueIdentifier, expenseId ?? null);
  const scope = expenseScope(request, user);
  return (await request.query(`
    SELECT TOP (100) CONVERT(varchar(20), a.id) AS id, LOWER(CONVERT(char(36), a.expense_id)) AS expenseId,
      a.actor_id AS actorId, a.from_status AS fromStatus, a.to_status AS toStatus,
      LOWER(CONVERT(char(36), a.correlation_id)) AS correlationId, a.created_at AS createdAt
    FROM dbo.audit_logs a JOIN dbo.expenses e ON a.expense_id = e.id
    WHERE (${scope}) AND (@expense IS NULL OR e.id = @expense)
    ORDER BY a.id DESC;
  `)).recordset;
}
