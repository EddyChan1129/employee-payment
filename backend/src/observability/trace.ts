import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { z } from "zod";
import { redis } from "../queues/connection";
import { logger } from "./logger";

export const traceId = z.uuid();
type TraceEntry = { component: "http" | "relay" | "worker"; outcome: string; durationMs?: number; [key: string]: unknown };
const traceKey = (id: string) => "expense-lab:trace:" + id;
export const requestLatencyKey = "expense-lab:samples:http";
export const workerLatencyKey = "expense-lab:samples:worker";

export function writeTrace(correlationId: string, entry: TraceEntry, latencyKey?: string) {
  const trace = { ...entry, correlationId, at: new Date().toISOString() };
  logger.info(trace, "trace");
  const key = traceKey(correlationId);
  const commands = redis.multi().lpush(key, JSON.stringify(trace)).ltrim(key, 0, 99).expire(key, 86400);
  if (latencyKey && entry.durationMs !== undefined) {
    commands.lpush(latencyKey, String(entry.durationMs)).ltrim(latencyKey, 0, 999).expire(latencyKey, 86400);
  }
  void commands.exec().catch(() => logger.warn({ correlationId }, "Trace buffer unavailable"));
}

export async function traceEntries(correlationId: string) {
  const entries = await redis.lrange(traceKey(correlationId), 0, 99);
  return entries.reverse().map(entry => JSON.parse(entry) as TraceEntry);
}

export const requestContext: RequestHandler = (req, res, next) => {
  const started = performance.now();
  req.requestId = randomUUID();
  const suppliedId = traceId.safeParse(req.get("x-correlation-id"));
  req.correlationId = suppliedId.success ? suppliedId.data.toLowerCase() : req.requestId;
  res.set("X-Request-ID", req.requestId);
  res.set("X-Correlation-ID", req.correlationId);
  res.on("finish", () => {
    const entry = {
      component: "http" as const, requestId: req.requestId,
      outcome: "response", durationMs: Math.round(performance.now() - started),
      method: req.method, route: req.route?.path ?? "unmatched", status: res.statusCode,
    };
    // Keep routine health probes out of latency percentiles.
    if (!req.originalUrl.startsWith("/health/")) writeTrace(req.correlationId, entry, requestLatencyKey);
  });
  next();
};
