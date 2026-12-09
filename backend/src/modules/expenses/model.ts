import { z } from "zod";
import { ApiError } from "../../middleware/errors";
import type { Role } from "../auth/session";

export const expenseStatus = z.enum(["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED", "PAID"]);
export type ExpenseStatus = z.infer<typeof expenseStatus>;
export const transitionAction = z.enum(["submit", "approve", "reject", "pay"]);
export type Action = z.infer<typeof transitionAction>;
export const uuid = z.uuid();
export const rowVersion = z.string().regex(/^[\da-fA-F]{16}$/).transform(value => value.toLowerCase());
const amount = z.string().regex(/^(0|[1-9]\d{0,16})\.\d{2}$/).refine(value => value !== "0.00");
export const newExpense = z.object({
  title: z.string().trim().min(1).max(120),
  items: z.array(z.object({ description: z.string().trim().min(1).max(160), amount }).strict()).min(1).max(50),
}).strict();
export const versionInput = z.object({ version: rowVersion }).strict();
export const idempotencyKey = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);

export const transitions = {
  submit: { role: "Employee", from: "DRAFT", to: "PENDING_APPROVAL" },
  approve: { role: "Manager", from: "PENDING_APPROVAL", to: "APPROVED" },
  reject: { role: "Manager", from: "PENDING_APPROVAL", to: "REJECTED" },
  pay: { role: "Finance", from: "APPROVED", to: "PAID" },
} satisfies Record<Action, { role: Role; from: ExpenseStatus; to: ExpenseStatus }>;

export function expenseTotal(items: { amount: string }[]) {
  const cents = items.reduce((sum, item) => sum + BigInt(item.amount.replace(".", "")), 0n);
  if (cents > 9_999_999_999_999_999_999n) {
    throw new ApiError(400, "TOTAL_TOO_LARGE", "The total exceeds DECIMAL(19,2)");
  }
  return String(cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
}

export type Expense = {
  id: string; employeeId: number; managerId: number; title: string; status: ExpenseStatus;
  total: string; currency: string; createdAt: Date; updatedAt: Date; version: string;
};
