import sql, { type config as SqlConfig, type Transaction } from "mssql";
import { env } from "../config/env";

export const databaseName = "ExpenseLab";

export function sqlConfig(database = databaseName, user = "expense_app", password = env.DB_APP_PASSWORD): SqlConfig {
  return {
    server: env.DB_HOST, port: env.DB_PORT, database, user, password,
    options: { encrypt: true, trustServerCertificate: true, abortTransactionOnError: true },
    pool: { min: 0, max: 12, idleTimeoutMillis: 30_000 },
    connectionTimeout: 5_000, requestTimeout: 60_000,
  };
}

let poolPromise: Promise<sql.ConnectionPool> | undefined;

export function database() {
  poolPromise ??= new sql.ConnectionPool(sqlConfig()).connect().catch(error => {
    poolPromise = undefined;
    throw error;
  });
  return poolPromise;
}

export async function closeDatabase() {
  const pool = await poolPromise;
  poolPromise = undefined;
  await pool?.close();
}

export async function inTransaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
  const transaction = (await database()).transaction();
  let rolledBack = false;
  transaction.on("rollback", () => { rolledBack = true; });
  await transaction.begin();
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    if (!rolledBack) await transaction.rollback().catch(() => undefined);
    throw error;
  }
}

// SQL Server owns this lock and releases it on commit, rollback, or disconnect.
export async function lockTransaction(transaction: Transaction, resource: string) {
  const { returnValue } = await transaction.request()
    .input("Resource", sql.NVarChar(255), resource)
    .input("LockMode", sql.VarChar(32), "Exclusive")
    .input("LockOwner", sql.VarChar(32), "Transaction")
    .input("LockTimeout", sql.Int, 10_000)
    .execute("sys.sp_getapplock");
  if (returnValue < 0) throw new Error("Could not acquire transaction lock");
}
