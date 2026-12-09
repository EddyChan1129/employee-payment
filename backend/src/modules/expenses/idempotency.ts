import { createHash } from "node:crypto";
import sql, { type Transaction } from "mssql";
import { inTransaction, lockTransaction } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import type { Expense } from "./model";

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function idempotentMutation(
  userId: number, operation: "create" | "submit", key: string, payload: unknown,
  mutate: (transaction: Transaction) => Promise<Expense>,
) {
  const hash = digest(payload);
  return inTransaction(async transaction => {
    await lockTransaction(transaction, "idempotency:" + digest([userId, operation, key]));
    const request = () => transaction.request().input("user", sql.Int, userId)
      .input("operation", sql.VarChar(20), operation).input("key", sql.VarChar(100), key);
    const { recordset } = await request().query<{ payloadHash: string; responseJson: string }>(`
      SELECT payload_hash AS payloadHash, response_json AS responseJson FROM dbo.idempotency_keys
      WHERE user_id = @user AND operation = @operation AND request_key = @key;
    `);
    const previous = recordset[0];
    if (previous) {
      if (previous.payloadHash !== hash) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "This key was already used with a different payload");
      }
      return { expense: JSON.parse(previous.responseJson) as Expense, replayed: true };
    }
    const expense = await mutate(transaction);
    await request().input("hash", sql.Char(64), hash).input("expense", sql.UniqueIdentifier, expense.id)
      .input("response", sql.NVarChar(sql.MAX), JSON.stringify(expense)).query(`
        INSERT dbo.idempotency_keys (user_id, operation, request_key, payload_hash, expense_id, response_json)
        VALUES (@user, @operation, @key, @hash, @expense, @response);
      `);
    return { expense, replayed: false };
  });
}
