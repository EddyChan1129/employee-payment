import { createApp } from "./app";
import { env } from "./config/env";
import { closeDatabase } from "./database/sql";
import { logger } from "./observability/logger";
import { redis } from "./queues/connection";
import { expenseQueue } from "./queues/expense-queue";

const server = createApp().listen(env.PORT, "0.0.0.0", () => logger.info({ port: env.PORT }, "API listening"));

function shutdown() {
  server.close(async () => {
    await expenseQueue().close();
    redis.disconnect();
    await closeDatabase();
  });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
