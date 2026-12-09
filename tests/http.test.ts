import { afterAll, expect, it } from "vitest";
import request from "supertest";

import { createApp } from "../backend/src/app";
import { redis } from "../backend/src/queues/connection";

const api = request(createApp());
afterAll(() => redis.disconnect());

it("serves liveness and carries a caller-supplied correlation ID", async () => {
  const correlation = "8ddf9223-9471-4c88-a1ed-1f433f4caf5f";
  const response = await api.get("/health/live").set("X-Correlation-ID", correlation).expect(200);
  expect(response.headers["x-correlation-id"]).toBe(correlation);
  expect(response.headers["x-request-id"]).not.toBe(correlation);
  expect(response.body).toEqual({ status: "live" });
});

it("rejects an invalid session before opening the database", async () => {
  const response = await api.get("/api/expenses").set("Authorization", "Bearer broken").expect(401);
  expect(response.body.code).toBe("UNAUTHORIZED");
});

it("publishes its OpenAPI document and rejects malformed JSON", async () => {
  const docs = await api.get("/openapi.json").expect(200);
  expect(docs.body.paths["/api/expenses/{id}/approve"].post).toBeDefined();
  const response = await api.post("/api/auth/login").type("json").send("{").expect(400);
  expect(response.body.code).toBe("INVALID_BODY");
});
