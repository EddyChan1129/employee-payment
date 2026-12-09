import sql from "mssql";
import { database } from "../database/sql";
import { redis } from "../queues/connection";
import { expenseQueue } from "../queues/expense-queue";
import { workerHeartbeatKey } from "../workers/control";
import { requestLatencyKey, traceEntries, workerLatencyKey } from "./trace";

export function percentiles(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const pick = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  return { sampleCount: sorted.length, p50: pick(0.5), p95: pick(0.95), p99: pick(0.99) };
}

export async function dashboardMetrics() {
  const pool = await database();
  const [requests, worker, queue, outbox, workerState, relayState] = await Promise.all([
    redis.lrange(requestLatencyKey, 0, 999), redis.lrange(workerLatencyKey, 0, 999),
    expenseQueue().getJobCounts("waiting", "active", "delayed", "failed", "completed"),
    pool.request().query<{ pending: number }>("SELECT COUNT(*) AS pending FROM dbo.outbox_events WHERE published_at IS NULL;"),
    redis.get(workerHeartbeatKey), redis.get("expense-lab:relay"),
  ]);
  return {
    requestLatencyMs: percentiles(requests.map(Number)), workerProcessingMs: percentiles(worker.map(Number)),
    queue, queueBacklog: queue.waiting + queue.delayed, failedJobCount: queue.failed, outboxBacklog: outbox.recordset[0].pending,
    workerState: workerState ?? "offline", relayState: relayState ?? "offline",
    pool: { size: pool.size, available: pool.available, borrowed: pool.borrowed, pending: pool.pending },
  };
}

export async function approvalTrace(correlationId: string) {
  const pool = await database();
  const [entries, audit, outbox] = await Promise.all([
    traceEntries(correlationId),
    pool.request().input("id", sql.UniqueIdentifier, correlationId).query(`
      SELECT CONVERT(varchar(20), id) AS id, LOWER(CONVERT(char(36), expense_id)) AS expenseId, from_status AS fromStatus, to_status AS toStatus,
        created_at AS createdAt FROM dbo.audit_logs WHERE correlation_id = @id ORDER BY id;
    `),
    pool.request().input("id", sql.UniqueIdentifier, correlationId).query(`
      SELECT LOWER(CONVERT(char(36), o.id)) AS id, o.kind, o.published_at AS publishedAt, p.processed_at AS processedAt,
        p.duration_ms AS durationMs, d.id AS deadLetterId, d.reason, d.attempts
      FROM dbo.outbox_events o LEFT JOIN dbo.processed_events p ON p.event_id = o.id
      LEFT JOIN dbo.dead_letter_jobs d ON d.event_id = o.id
      WHERE o.correlation_id = @id ORDER BY o.created_at, d.id;
    `),
  ]);
  return { correlationId, entries, audit: audit.recordset, outbox: outbox.recordset };
}
