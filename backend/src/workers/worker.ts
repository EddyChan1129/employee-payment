import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "bullmq";
import { env } from "../config/env";
import { closeDatabase } from "../database/sql";
import { logger } from "../observability/logger";
import { connectRedis, redis } from "../queues/connection";
import { queueName, type Message, type Outcome } from "../queues/expense-queue";
import { processExpenseEvent } from "./consumer";
import { workerControlKey, workerHeartbeatKey } from "./control";


async function run() {
  const broker = connectRedis(true);
  let worker: Worker<Message, Outcome> | undefined;
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    while (!stopping) {
      try {
        const paused = env.LAB_ENABLED && await redis.get(workerControlKey) === "stopped";
        if (paused && worker) {
          await redis.set(workerHeartbeatKey, "draining", "EX", 30);
          await worker.close();
          worker = undefined;
        }
        if (!paused && !worker) {
          worker = new Worker<Message, Outcome>(queueName, processExpenseEvent, { connection: broker, concurrency: 3 });
          worker.on("error", error => logger.warn({ errorType: error.name }, "queue worker error"));
          await worker.waitUntilReady();
        }
        await redis.set(workerHeartbeatKey, paused ? "stopped" : "running", "EX", 15);
      } catch (error) {
        logger.error({ errorType: (error as Error).name }, "worker control tick failed");
      }
      await delay(400);
    }
  } finally {
    await worker?.close();
    broker.disconnect();
    redis.disconnect();
    await closeDatabase();
  }
}

void run().catch(error => {
  logger.error({ errorType: error.name }, "worker stopped unexpectedly");
  process.exitCode = 1;
});
