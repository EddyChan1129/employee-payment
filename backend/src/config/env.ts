import { z } from "zod";

export const env = z.object({
  DB_HOST: z.string().default("127.0.0.1"),
  DB_PORT: z.coerce.number().int().positive().default(1433),
  DB_APP_PASSWORD: z.string().default("ExpenseLabApp!2026"),
  MSSQL_SA_PASSWORD: z.string().default("ExpenseLabSa!2026"),
  DEMO_PASSWORD: z.string().min(8).default("ExpenseLab!2026"),
  JWT_SECRET: z.string().min(32).default("local-expense-lab-only-change-this-secret"),
  LAB_ENABLED: z.enum(["true", "false"]).default("false").transform(value => value === "true"),
  REDIS_URL: z.url().default("redis://127.0.0.1:6379"),
  SMTP_HOST: z.string().default("127.0.0.1"),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  EXPORT_DIR: z.string().default("exports"),
  PORT: z.coerce.number().int().positive().default(4000),
}).parse(process.env);
