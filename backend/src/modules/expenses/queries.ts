import sql, { type Request, type Transaction } from "mssql";
import { database } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import type { Actor } from "../auth/session";
import type { Expense, ExpenseStatus } from "./model";

export function expenseColumns(alias: string) {
  return `LOWER(CONVERT(char(36), ${alias}.id)) AS id, ${alias}.employee_id AS employeeId, ${alias}.manager_id AS managerId,
    ${alias}.title, ${alias}.status, CONVERT(varchar(22), ${alias}.total) AS total, ${alias}.currency,
    ${alias}.created_at AS createdAt, ${alias}.updated_at AS updatedAt,
    LOWER(CONVERT(char(16), CONVERT(binary(8), ${alias}.version), 2)) AS version`;
}

export function expenseScope(request: Request, user: Actor) {
  switch (user.role) {
    case "Employee":
      request.input("viewer", sql.Int, user.id);
      return "e.employee_id = @viewer";
    case "Manager":
      request.input("viewer", sql.Int, user.id);
      return "e.manager_id = @viewer AND e.status <> 'DRAFT'";
    case "Finance":
      return "e.status IN ('APPROVED','PAID')";
    case "Admin":
      return "1 = 1";
  }
}

export async function listExpenses(user: Actor, status?: ExpenseStatus) {
  const request = (await database()).request();
  const scope = expenseScope(request, user);
  request.input("status", sql.VarChar(20), status ?? null);
  return (await request.query<Expense>(`
    SELECT TOP (100) ${expenseColumns("e")} FROM dbo.expenses e
    WHERE (${scope}) AND (@status IS NULL OR e.status = @status)
    ORDER BY e.created_at DESC, e.id DESC;
  `)).recordset;
}

export async function findExpense(request: Request, user: Actor, id: string) {
  const scope = expenseScope(request, user);
  const result = await request.input("id", sql.UniqueIdentifier, id).query<Expense>(`
    SELECT ${expenseColumns("e")} FROM dbo.expenses e WHERE e.id = @id AND (${scope});
  `);
  const expense = result.recordset[0];
  if (!expense) throw new ApiError(404, "EXPENSE_NOT_FOUND", "Expense not found in your scope");
  return expense;
}

export async function expenseDetail(user: Actor, id: string) {
  const pool = await database();
  const expense = await findExpense(pool.request(), user, id);
  const { recordset } = await pool.request().input("id", sql.UniqueIdentifier, id)
    .query("SELECT id, description, CONVERT(varchar(22), amount) AS amount FROM dbo.expense_items WHERE expense_id = @id ORDER BY id;");
  return { ...expense, items: recordset };
}

export async function insertExpense(
  transaction: Transaction, user: Actor, title: string, total: string,
  items: { description: string; amount: string }[],
) {
  const { recordset } = await transaction.request()
    .input("employee", sql.Int, user.id).input("manager", sql.Int, user.managerId)
    .input("title", sql.NVarChar(120), title).input("total", sql.VarChar(22), total)
    .query<Expense>(`
      INSERT dbo.expenses (employee_id, manager_id, title, total)
      OUTPUT ${expenseColumns("inserted")}
      VALUES (@employee, @manager, @title, CONVERT(decimal(19,2), @total));
    `);
  const expense = recordset[0];
  // Binding each decimal as a string prevents mssql's numeric parser from rounding it.
  for (const item of items) {
    await transaction.request().input("expense", sql.UniqueIdentifier, expense.id)
      .input("description", sql.NVarChar(160), item.description).input("amount", sql.VarChar(22), item.amount)
      .query("INSERT dbo.expense_items (expense_id, description, amount) VALUES (@expense, @description, CONVERT(decimal(19,2), @amount));");
  }
  return expense;
}

export async function updateExpense(
  transaction: Transaction, user: Actor, expense: Expense, version: string, nextStatus: ExpenseStatus,
) {
  const request = transaction.request()
    .input("id", sql.UniqueIdentifier, expense.id).input("version", sql.VarBinary(8), Buffer.from(version, "hex"))
    .input("from", sql.VarChar(20), expense.status).input("to", sql.VarChar(20), nextStatus);
  const scope = expenseScope(request, user);
  const { recordset } = await request.query<Expense>(`
    UPDATE e SET status = @to, updated_at = SYSUTCDATETIME()
    OUTPUT ${expenseColumns("inserted")}
    FROM dbo.expenses e
    WHERE e.id = @id AND e.version = @version AND e.status = @from AND (${scope});
  `);
  if (!recordset[0]) throw new ApiError(409, "STALE_VERSION", "Expense changed. Refresh before trying again.");
  return recordset[0];
}
