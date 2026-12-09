import { Router, type RequestHandler } from "express";
import sql from "mssql";
import { z } from "zod";
import { database } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { hashPassword, verifyPassword } from "./password";
import { actor, sessionUserId, signSession, type Actor } from "./session";

const userColumns = "id, email, name, role, manager_id AS managerId";
const dummyHash = hashPassword("used to equalize missing-account verification");
const loginInput = z.object({ email: z.email().max(254), password: z.string().min(1).max(256) }).strict();

export const authenticate: RequestHandler = async (req, _res, next) => {
  const id = sessionUserId(req.get("authorization"));
  const { recordset } = await (await database()).request().input("id", sql.Int, id)
    .query<Actor>(`SELECT ${userColumns} FROM dbo.users WHERE id = @id;`);
  if (!recordset[0]) throw new ApiError(401, "UNAUTHORIZED", "A valid session is required");
  req.actor = recordset[0];
  next();
};

export const authRoutes = Router();

authRoutes.post("/login", async (req, res) => {
  const { email, password } = loginInput.parse(req.body);
  const { recordset } = await (await database()).request().input("email", sql.VarChar(254), email.toLowerCase())
    .query<Actor & { passwordHash: string }>(`
      SELECT ${userColumns}, password_hash AS passwordHash FROM dbo.users WHERE email = @email;
    `);
  const user = recordset[0];
  const valid = await verifyPassword(password, user?.passwordHash ?? dummyHash);
  if (!user || !valid) throw new ApiError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  const { passwordHash: _passwordHash, ...publicUser } = user;
  res.json({ token: signSession(user.id), user: publicUser });
});

authRoutes.get("/me", authenticate, (req, res) => {
  res.json(actor(req));
});
