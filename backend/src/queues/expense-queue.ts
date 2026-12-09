import { Queue, type Job } from "bullmq";
import { redis } from "./connection";
import type { OutboxEvent } from "../modules/outbox/queries";

export const queueName = "expense-events";
export type Message = {
  eventId: string;
  correlationId: string;
  replay?: boolean;
};
export type Outcome = { outcome: "sent" | "exported" | "duplicate"; rowCount?: number };
export type ExpenseJob = Job<Message, Outcome>;

const queueOptions = {
  connection: redis,
  defaultJobOptions: {
    attempts: 4,
    backoff: { type: "exponential", delay: 1800, jitter: 0.4 },
  },
};

let queue: Queue<Message, Outcome> | undefined;

export function expenseQueue() {
  queue ??= new Queue<Message, Outcome>(queueName, queueOptions);
  return queue;
}

export async function publishJob(event: OutboxEvent, jobId = event.id, replay = false) {
  const data: Message = { eventId: event.id, correlationId: event.correlationId, replay };
  return expenseQueue().add(event.kind, data, { jobId });
}

export async function describeJob(jobId: string) {
  const queue = expenseQueue();
  const job = await queue.getJob(jobId);
  if (!job) return null;
  const state = await job.getState();
  // BullMQ stores the actual jittered due timestamp in the delayed set score (12 low bits order ties).
  const score = state === "delayed" ? await redis.zscore(queue.toKey("delayed"), jobId) : null;
  return {
    id: job.id, eventId: job.data.eventId, state, attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts,
    nextRetryAt: score === null ? null : new Date(Math.floor(Number(score) / 4096)).toISOString(),
    result: job.returnvalue, failedReason: job.failedReason || null,
  };
}
