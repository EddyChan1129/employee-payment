import { randomUUID } from "node:crypto";
import sql from "mssql";
import { database, inTransaction } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { redis } from "../../queues/connection";
import { describeJob, publishJob } from "../../queues/expense-queue";
import { deadLetters } from "../outbox/dead-letters";
import { addEvent, eventColumns, type OutboxEvent } from "../outbox/queries";

export async function createLabEvents(
  correlationId: string, options: { count: number; forceFailure: boolean; crash: boolean },
) {
  const ids = Array.from({ length: options.count }, () => randomUUID());
  if (options.crash) await redis.set("expense-lab:crash:" + ids[0], "1", "EX", 120);
  await inTransaction(async transaction => {
    for (const id of ids) await addEvent(transaction, { id, kind: "lab.email", correlationId, forceFailure: options.forceFailure });
  });
  return ids;
}

async function findEvent(id: string) {
  const { recordset } = await (await database()).request().input("id", sql.UniqueIdentifier, id)
    .query<OutboxEvent & { publishedAt: Date | null }>(`
      SELECT ${eventColumns}, published_at AS publishedAt FROM dbo.outbox_events WHERE id = @id;
    `);
  if (!recordset[0]) throw new ApiError(404, "EVENT_NOT_FOUND", "Outbox event not found");
  return recordset[0];
}

export async function duplicateEvent(id: string) {
  const event = await findEvent(id);
  if (!event.publishedAt) throw new ApiError(409, "UNPUBLISHED_EVENT", "Wait for the relay to publish this event first");
  // Two job IDs bypass broker job-ID deduplication and exercise the database receipt.
  const jobIds = [event.id, "duplicate-" + event.id, "duplicate2-" + event.id];
  await Promise.all(jobIds.map(jobId => publishJob(event, jobId)));
  return jobIds;
}

export async function eventEvidence(id: string) {
  const event = await findEvent(id);
  const pool = await database();
  const [letters, receipt] = await Promise.all([
    deadLetters(id),
    pool.request().input("id", sql.UniqueIdentifier, id).query(`
      SELECT LOWER(CONVERT(char(36), event_id)) AS eventId, processed_at AS processedAt, duration_ms AS durationMs FROM dbo.processed_events WHERE event_id = @id;
    `),
  ]);
  const jobIds = new Set([id, "duplicate-" + id, "duplicate2-" + id]);
  for (const row of letters) if (row.replayedAt) jobIds.add("replay-" + row.id);
  const jobs = (await Promise.all([...jobIds].map(describeJob))).filter(Boolean);
  return { event, jobs, processed: receipt.recordset, deadLetters: letters };
}
