import sql from "mssql";
import { inTransaction, lockTransaction } from "../database/sql";
import { writeReport } from "../modules/exports/service";
import { eventColumns, type OutboxEvent } from "../modules/outbox/queries";
import { workerLatencyKey, writeTrace } from "../observability/trace";
import type { ExpenseJob, Outcome } from "../queues/expense-queue";
import { deliverEmail } from "./email";

export async function processExpenseEvent(job: ExpenseJob): Promise<Outcome> {
  const started = performance.now();
  const { eventId, correlationId, replay } = job.data;
  const context = { component: "worker" as const, eventId, jobId: job.id, attempt: job.attemptsMade + 1 };
  const duration = () => Math.round(performance.now() - started);
  writeTrace(correlationId, { ...context, outcome: "started" });
  try {
    const result = await inTransaction<Outcome>(async transaction => {
      await lockTransaction(transaction, "event:" + eventId);
      const receipt = await transaction.request().input("id", sql.UniqueIdentifier, eventId)
        .query("SELECT 1 FROM dbo.processed_events WHERE event_id = @id;");
      if (receipt.recordset.length) return { outcome: "duplicate" };

      const { recordset } = await transaction.request().input("id", sql.UniqueIdentifier, eventId)
        .query<OutboxEvent>(`SELECT ${eventColumns} FROM dbo.outbox_events WHERE id = @id;`);
      const event = recordset[0];
      if (!event) throw new Error("Outbox event not found");

      let result: Outcome;
      if (event.exportId) {
        const rowCount = await writeReport(transaction, event.exportId);
        result = { outcome: "exported", rowCount };
      } else {
        await deliverEmail(transaction, event, replay === true);
        result = { outcome: "sent" };
      }
      await transaction.request().input("id", sql.UniqueIdentifier, event.id)
        .input("duration", sql.Int, duration()).query(`
          INSERT dbo.processed_events (event_id, duration_ms) VALUES (@id, @duration);
        `);
      return result;
    });
    writeTrace(correlationId, { ...context, ...result, durationMs: duration() }, workerLatencyKey);
    return result;
  } catch (error) {
    const injected = error instanceof Error && error.message === "Injected SMTP failure";
    const failure = injected ? "Injected SMTP failure" : "Worker operation failed";
    writeTrace(correlationId, { ...context, outcome: "failed", reason: failure, durationMs: duration() }, workerLatencyKey);
    // BullMQ persists thrown error messages, so avoid sending raw SQL or SMTP errors onwards.
    throw new Error(failure);
  }
}
