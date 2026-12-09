import { readFile } from "node:fs/promises";
import sql from "mssql";
import { env } from "../config/env";
import { databaseName, sqlConfig } from "./sql";

async function seed() {
  const pool = await new sql.ConnectionPool(sqlConfig(databaseName, "sa", env.MSSQL_SA_PASSWORD)).connect();
  try {
    await pool.request().batch(await readFile("database/seeds/002-benchmark.sql", "utf8"));
    const result = await pool.request().query("SELECT COUNT(*) AS seeded FROM dbo.benchmark_expenses;");
    console.log(result.recordset[0]);
  } finally {
    await pool.close();
  }
}

seed().catch(error => { console.error(error); process.exitCode = 1; });
