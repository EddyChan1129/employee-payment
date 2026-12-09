import { randomUUID } from "node:crypto";
import sql, { type Transaction } from "mssql";

export type EventKind = "approval.email" | "report.export" | "lab.email";
export type OutboxEvent = {
  id: string; kind: EventKind; correlationId: string; forceFailure: boolean;
  expenseId: string | null; exportId: string | null;
};
export const eventColumns = `LOWER(CONVERT(char(36), id)) AS id, kind,
  LOWER(CONVERT(char(36), correlation_id)) AS correlationId, force_failure AS forceFailure,
  LOWER(CONVERT(char(36), expense_id)) AS expenseId, LOWER(CONVERT(char(36), export_id)) AS exportId`;

export async function addEvent(transaction: Transaction, event: {
  kind: EventKind; correlationId: string; expenseId?: string; exportId?: string; forceFailure?: boolean; id?: string;
}) {
  const id = event.id ?? randomUUID();
  await transaction.request().input("id", sql.UniqueIdentifier, id)
    .input("kind", sql.VarChar(24), event.kind).input("correlation", sql.UniqueIdentifier, event.correlationId)
    .input("expense", sql.UniqueIdentifier, event.expenseId ?? null).input("export", sql.UniqueIdentifier, event.exportId ?? null)
    .input("fail", sql.Bit, event.forceFailure ?? false).query(`
      INSERT dbo.outbox_events (id, kind, expense_id, export_id, correlation_id, force_failure)
      VALUES (@id, @kind, @expense, @export, @correlation, @fail);
    `);
  return id;
}
