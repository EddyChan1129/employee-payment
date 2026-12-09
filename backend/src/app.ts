import express from "express";
import swagger from "swagger-ui-express";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { createBullBoard } from "@bull-board/api";
import { ExpressAdapter } from "@bull-board/express";
import { env } from "./config/env";
import { database } from "./database/sql";
import { ApiError, errorHandler } from "./middleware/errors";
import { authenticate, authRoutes } from "./modules/auth/routes";
import { actor } from "./modules/auth/session";
import { auditRoutes, expenseRoutes } from "./modules/expenses/routes";
import { exportRoutes } from "./modules/exports/routes";
import { labRoutes } from "./modules/learning-lab/routes";
import { dashboardMetrics } from "./observability/metrics";
import { requestContext } from "./observability/trace";
import { openApi } from "./openapi";
import { redis } from "./queues/connection";
import { expenseQueue } from "./queues/expense-queue";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(requestContext);
  app.use(express.json({ limit: "32kb" }));
  app.get("/health/live", (_req, res) => res.json({ status: "live" }));
  app.get("/health/ready", async (_req, res) => {
    const checks = await Promise.allSettled([
      database().then(pool => pool.request().query("SELECT TOP (1) code FROM dbo.roles;")), redis.ping(),
    ]);
    const ready = checks.every(check => check.status === "fulfilled");
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "unavailable", database: checks[0].status === "fulfilled", redis: checks[1].status === "fulfilled",
    });
  });
  app.get("/openapi.json", (_req, res) => res.json(openApi));
  app.use("/docs", swagger.serve, swagger.setup(openApi));
  if (env.LAB_ENABLED) {
    const adapter = new ExpressAdapter();
    adapter.setBasePath("/queues");
    createBullBoard({ queues: [new BullMQAdapter(expenseQueue(), { readOnlyMode: true })], serverAdapter: adapter });
    app.use("/queues", adapter.getRouter());
  }

  app.use("/api/auth", authRoutes);
  app.use("/api", authenticate);
  app.get("/api/settings", (_req, res) => res.json({ labEnabled: env.LAB_ENABLED }));
  app.use("/api/expenses", expenseRoutes);
  app.use("/api/audit", auditRoutes);
  app.use("/api/exports", exportRoutes);
  app.get("/api/metrics", async (req, res) => {
    actor(req, "Admin");
    res.json(await dashboardMetrics());
  });
  app.use("/api/lab", labRoutes);
  app.use((_req, _res, next) => next(new ApiError(404, "NOT_FOUND", "Endpoint not found")));
  app.use(errorHandler);
  return app;
}
