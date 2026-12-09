import { setTimeout as delay } from "node:timers/promises";
import sql from "mssql";
import { env } from "../../config/env";
import { closeDatabase, inTransaction } from "../../database/sql";
import { logger } from "../../observability/logger";
import { writeTrace } from "../../observability/trace";
import { redis } from "../../queues/connection";
import { expenseQueue, publishJob } from "../../queues/expense-queue";
import { reconcileFailedJobs } from "./dead-letters";
import { eventColumns, type OutboxEvent } from "./queries";

async function publishNext() {
  return inTransaction(async transaction => {
    const { recordset } = await transaction.request().query<OutboxEvent>(`
      SELECT TOP (1) ${eventColumns}
      FROM dbo.outbox_events WITH (UPDLOCK, READPAST, ROWLOCK)
      WHERE published_at IS NULL ORDER BY created_at, id;
    `);
    const event = recordset[0];
    if (!event) return;

    const job = await publishJob(event);
    writeTrace(event.correlationId, { component: "relay", outcome: "queue-accepted", eventId: event.id, jobId: job.id });
    if (env.LAB_ENABLED && await redis.getdel("expense-lab:crash:" + event.id)) {
      const details = { component: "relay" as const, outcome: "crashed-before-mark", eventId: event.id };
      await redis.lpush("expense-lab:trace:" + event.correlationId,
        JSON.stringify({ ...details, correlationId: event.correlationId, at: new Date().toISOString() }));
      logger.warn(details, "simulated relay crash");
      process.exit(76);
    }
    await transaction.request().input("id", sql.UniqueIdentifier, event.id)
      .query("UPDATE dbo.outbox_events SET published_at = SYSUTCDATETIME() WHERE id = @id;");
    return event;
  });
}

async function run() {
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  let reconcileAt = 0;
  try {
    while (!stopping) {
      try {
        await redis.set("expense-lab:relay", "running", "EX", 15);
        if (Date.now() >= reconcileAt) {
          await reconcileFailedJobs();
          reconcileAt = Date.now() + 3000;
        }
        const event = await publishNext();
        if (event) {
          writeTrace(event.correlationId, { component: "relay", outcome: "marked-published", eventId: event.id });
          continue;
        }
      } catch (error) {
        logger.error({ errorType: (error as Error).name, driverCode: (error as { code?: string }).code }, "relay tick failed");
      }
      await delay(400);
    }
  } finally {
    await expenseQueue().close();
    redis.disconnect();
    await closeDatabase();
  }
}

void run().catch(error => {
  logger.error({ errorType: error.name }, "relay stopped unexpectedly");
  process.exitCode = 1;
});
