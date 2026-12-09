import sql from "mssql";
import { database, inTransaction, lockTransaction } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { expenseQueue, publishJob } from "../../queues/expense-queue";
import { eventColumns, type OutboxEvent } from "./queries";

export async function reconcileFailedJobs() {
  const queue = expenseQueue();
  // Failed jobs are retained. Re-reading them also recovers if a process died before recording the failure in SQL.
  const pageSize = 100;
  for (let start = 0; ; start += pageSize) {
    const failed = await queue.getFailed(start, start + pageSize - 1);
    for (const job of failed) {
      if (!job.id || !job.finishedOn || job.attemptsMade < 1) continue;
      await inTransaction(async transaction => {
        const { rowsAffected } = await transaction.request().input("event", sql.UniqueIdentifier, job.data.eventId)
          .input("job", sql.VarChar(100), job.id).input("finished", sql.BigInt, job.finishedOn)
          .input("attempts", sql.Int, job.attemptsMade)
          .input("reason", sql.VarChar(120), job.failedReason === "Injected SMTP failure" ? job.failedReason : "Worker operation failed")
          .query(`
            IF NOT EXISTS (
              SELECT 1 FROM dbo.dead_letter_jobs WITH (UPDLOCK, HOLDLOCK)
              WHERE queue_job_id = @job AND failed_epoch_ms = @finished
            )
              INSERT dbo.dead_letter_jobs (event_id, queue_job_id, failed_epoch_ms, attempts, reason)
              VALUES (@event, @job, @finished, @attempts, @reason);
          `);
        if (rowsAffected[0]) {
          await transaction.request().input("event", sql.UniqueIdentifier, job.data.eventId).query(`
            UPDATE j SET status = 'FAILED' FROM dbo.export_jobs j
            JOIN dbo.outbox_events o ON j.id = o.export_id WHERE o.id = @event AND j.status = 'QUEUED';
          `);
        }
      });
    }
    if (failed.length < pageSize) break;
  }
}

export async function deadLetters(eventId: string) {
  return (await (await database()).request().input("id", sql.UniqueIdentifier, eventId).query(`
    SELECT id, queue_job_id AS jobId, attempts, reason, created_at AS createdAt, replayed_at AS replayedAt
    FROM dbo.dead_letter_jobs WHERE event_id = @id ORDER BY id;
  `)).recordset;
}

export async function replayDeadLetter(id: number) {
  return inTransaction(async transaction => {
    await lockTransaction(transaction, "replay:" + id);
    const row = (await transaction.request().input("id", sql.Int, id)
      .query<{ eventId: string; replayedAt: Date | null }>(
        "SELECT event_id AS eventId, replayed_at AS replayedAt FROM dbo.dead_letter_jobs WHERE id = @id;",
      )).recordset[0];
    if (!row) throw new ApiError(404, "DEAD_LETTER_NOT_FOUND", "Dead letter not found");
    const jobId = "replay-" + id;
    if (row.replayedAt) return { eventId: row.eventId, jobId, replayed: true };
    const event = (await transaction.request().input("id", sql.UniqueIdentifier, row.eventId)
      .query<OutboxEvent>(`SELECT ${eventColumns} FROM dbo.outbox_events WHERE id = @id;`)).recordset[0];
    await publishJob(event, jobId, true);
    await transaction.request().input("id", sql.Int, id)
      .query("UPDATE dbo.dead_letter_jobs SET replayed_at = SYSUTCDATETIME() WHERE id = @id;");
    return { eventId: row.eventId, jobId, replayed: false };
  });
}
