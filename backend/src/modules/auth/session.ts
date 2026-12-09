import { randomUUID } from "node:crypto";
import type { Request } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../../config/env";
import { ApiError } from "../../middleware/errors";

export const roleSchema = z.enum(["Employee", "Manager", "Finance", "Admin"]);
export type Role = z.infer<typeof roleSchema>;
export type Actor = { id: number; email: string; name: string; role: Role; managerId: number | null };
const issuer = "expense-learning-lab";
const audience = "expense-api";

declare global {
  namespace Express {
    interface Request {
      actor?: Actor;
      requestId: string;
      correlationId: string;
    }
  }
}

export function signSession(userId: number, expiresIn = 3600) {
  return jwt.sign({}, env.JWT_SECRET, {
    algorithm: "HS256", subject: String(userId), jwtid: randomUUID(), expiresIn, issuer, audience,
  });
}

export function sessionUserId(authorization: string | undefined) {
  try {
    const [scheme, token, extra] = authorization?.split(" ") ?? [];
    if (scheme !== "Bearer" || !token || extra) throw new Error();
    const claims = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"], issuer, audience });
    if (typeof claims === "string" || !claims.sub || !/^\d+$/.test(claims.sub)) throw new Error();
    return z.coerce.number().int().min(1).max(2_147_483_647).parse(claims.sub);
  } catch {
    throw new ApiError(401, "UNAUTHORIZED", "A valid session is required");
  }
}

export function actor(req: Request, ...roles: Role[]) {
  if (!req.actor) throw new ApiError(401, "UNAUTHORIZED", "Sign in to continue");
  if (roles.length && !roles.includes(req.actor.role)) {
    throw new ApiError(403, "FORBIDDEN", "This role cannot perform that operation");
  }
  return req.actor;
}
