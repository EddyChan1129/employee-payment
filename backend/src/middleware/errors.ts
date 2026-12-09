import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { logger } from "../observability/logger";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const identifiers = { requestId: req.requestId, correlationId: req.correlationId };
  if (error instanceof ApiError) {
    res.status(error.status).json({ ...identifiers, code: error.code, message: error.message });
    return;
  }
  if (error instanceof ZodError) {
    const fields = error.issues.map(issue => ({ path: issue.path.join("."), problem: issue.code }));
    res.status(400).json({ ...identifiers, code: "VALIDATION_ERROR", message: "Invalid request", fields });
    return;
  }
  if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({ ...identifiers, code: "INVALID_BODY", message: "Invalid request body" });
    return;
  }
  logger.error({ ...identifiers, errorType: error.name, driverCode: error.code, sqlNumber: error.number }, "request failed");
  res.status(500).json({ ...identifiers, code: "INTERNAL_ERROR", message: "Unexpected server error" });
};
