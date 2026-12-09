import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import sql from "mssql";
import { env } from "../config/env";
import { hashPassword } from "../modules/auth/password";
import { databaseName, sqlConfig } from "./sql";

async function migrate() {
  const master = await new sql.ConnectionPool(sqlConfig("master", "sa", env.MSSQL_SA_PASSWORD)).connect();
  try {
    await master.request().batch("IF DB_ID(N'ExpenseLab') IS NULL CREATE DATABASE ExpenseLab;");
    await master.request().input("password", sql.NVarChar(128), env.DB_APP_PASSWORD).query(`
      DECLARE @loginSql nvarchar(512);
      IF SUSER_ID(N'expense_app') IS NULL
        SET @loginSql = N'CREATE LOGIN expense_app WITH PASSWORD = ' + QUOTENAME(@password, '''');
      ELSE
        SET @loginSql = N'ALTER LOGIN expense_app WITH PASSWORD = ' + QUOTENAME(@password, '''');
      EXEC sp_executesql @loginSql;
    `);
  } finally {
    await master.close();
  }

  const pool = await new sql.ConnectionPool(sqlConfig(databaseName, "sa", env.MSSQL_SA_PASSWORD)).connect();
  try {
    await pool.request().batch(`
      IF USER_ID(N'expense_app') IS NULL CREATE USER expense_app FOR LOGIN expense_app;
      IF OBJECT_ID(N'dbo.schema_migrations') IS NULL
        CREATE TABLE dbo.schema_migrations (name nvarchar(160) PRIMARY KEY, applied_at datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
    `);
    const migrationDir = resolve("database/migrations");
    for (const file of (await readdir(migrationDir)).filter(name => name.endsWith(".sql")).sort()) {
      const applied = await pool.request().input("name", sql.NVarChar(160), file)
        .query("SELECT name FROM dbo.schema_migrations WHERE name = @name;");
      if (applied.recordset.length) continue;

      const transaction = pool.transaction();
      let rolledBack = false;
      transaction.on("rollback", () => { rolledBack = true; });
      await transaction.begin();
      try {
        const source = await readFile(resolve(migrationDir, file), "utf8");
        for (const batch of source.split(/^\s*GO\s*$/im).filter(text => text.trim())) {
          await transaction.request().batch(batch);
        }
        await transaction.request().input("name", sql.NVarChar(160), file)
          .query("INSERT dbo.schema_migrations (name) VALUES (@name);");
        await transaction.commit();
        console.log("Applied migration", file);
      } catch (error) {
        if (!rolledBack) await transaction.rollback().catch(() => undefined);
        throw error;
      }
    }
    const demoSeed = await readFile(resolve("database/seeds/001-demo.sql"), "utf8");
    await pool.request().input("passwordHash", sql.VarChar(161), hashPassword(env.DEMO_PASSWORD)).query(demoSeed);
    await pool.request().batch(await readFile(resolve("database/seeds/002-benchmark.sql"), "utf8"));
    console.log("Demo and benchmark seed verified");
  } finally {
    await pool.close();
  }
}

migrate().catch(error => { console.error(error); process.exitCode = 1; });
