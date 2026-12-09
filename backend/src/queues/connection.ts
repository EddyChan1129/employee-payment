import { Redis } from "ioredis";
import { env } from "../config/env";
import { logger } from "../observability/logger";

export function connectRedis(forWorker = false) {
  const connection = new Redis(env.REDIS_URL, {
    lazyConnect: true, connectTimeout: 3000,
    maxRetriesPerRequest: forWorker ? null : 1,
    commandTimeout: forWorker ? undefined : 5000,
  });
  connection.on("error", error => logger.warn({ errorType: error.name }, "Redis connection error"));
  return connection;
}

export const redis = connectRedis();
