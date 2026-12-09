import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sql from "mssql";
import { z } from "zod";
import { database, sqlConfig } from "../../database/sql";
import { ApiError } from "../../middleware/errors";
import { csvRows, streamQuery } from "../exports/csv";

type BenchmarkRow = { id: number; departmentId: number; submittedAt: Date; amount: string };
const fields = "id, department_id AS departmentId, submitted_at AS submittedAt, CONVERT(varchar(22), amount) AS amount";
const order = "ORDER BY submitted_at DESC, id DESC";
const dataset = "dbo.benchmark_expenses";
const day = "2024-06-01";
const pageSize = 30;
const pageOffset = 3500;
const department = 7;

const cursorSchema = z.object({ submittedAt: z.iso.datetime(), id: z.number().int().min(1).max(100000) }).strict();
type Cursor = z.infer<typeof cursorSchema>;

function encodeCursor(row: BenchmarkRow | undefined) {
  if (!row) return null;
  return Buffer.from(JSON.stringify({ submittedAt: row.submittedAt.toISOString(), id: row.id })).toString("base64url");
}

function decodeCursor(value: string): Cursor {
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString()));
  } catch {
    throw new ApiError(400, "INVALID_CURSOR", "The pagination cursor is invalid");
  }
}

function bindCursor(request: sql.Request, cursor: Cursor) {
  return request.input("cursorDate", sql.DateTime2(3), new Date(cursor.submittedAt)).input("cursorId", sql.Int, cursor.id);
}

const beforeCursor = "(submitted_at < @cursorDate OR (submitted_at = @cursorDate AND id < @cursorId))";
const keysetQuery = `SELECT TOP (@take) ${fields} FROM ${dataset}
  WHERE department_id = @department AND ${beforeCursor} ${order};`;

export async function benchmarkPage(cursorValue?: string) {
  const request = (await database()).request().input("take", sql.Int, pageSize).input("department", sql.Int, department);
  let query = `SELECT TOP (@take) ${fields} FROM ${dataset} WHERE department_id = @department ${order};`;
  if (cursorValue) {
    bindCursor(request, decodeCursor(cursorValue));
    query = keysetQuery;
  }
  const { recordset } = await request.query<BenchmarkRow>(query);
  return { rows: recordset, nextCursor: recordset.length === pageSize ? encodeCursor(recordset.at(-1)) : null };
}

async function measureQuery(request: sql.Request, query: string) {
  const messages: string[] = [];
  request.on("info", info => messages.push(info.message));
  const started = performance.now();
  const { recordset } = await request.query<BenchmarkRow>(`
    SET LANGUAGE us_english;
    SET STATISTICS IO ON;
    BEGIN TRY
      ${query}
      SET STATISTICS IO OFF;
    END TRY
    BEGIN CATCH
      SET STATISTICS IO OFF;
      THROW;
    END CATCH
  `);
  const reads = messages.flatMap(message => [...message.matchAll(/\blogical reads (\d+), physical reads/gi)])
    .map(match => Number(match[1]));
  return {
    query, durationMs: performance.now() - started,
    logicalReads: reads.length ? reads.reduce((sum, count) => sum + count, 0) : null,
    ioMessages: messages.filter(message => message.includes("logical reads")),
    rowCount: recordset.length, rows: recordset, nextCursor: encodeCursor(recordset.at(-1)),
  };
}

export async function compareQueries(kind: "index" | "sargable" | "pagination") {
  const pool = await database();
  const request = () => pool.request().input("department", sql.Int, department);
  if (kind === "index" || kind === "sargable") {
    const dateRequest = () => request().input("day", sql.Date, new Date(day + "T00:00:00Z"));
    const dateRange = "submitted_at >= @day AND submitted_at < DATEADD(day, 1, @day)";
    const baselinePredicate = kind === "sargable" ? "DATEDIFF(day, @day, submitted_at) = 0" : dateRange;
    const forceScan = kind === "index" ? " WITH (INDEX(0))" : "";
    const variants = [
      await measureQuery(dateRequest(), `SELECT ${fields} FROM ${dataset}${forceScan}
        WHERE department_id = @department AND ${baselinePredicate} ${order};`),
      await measureQuery(dateRequest(), `SELECT ${fields} FROM ${dataset}
        WHERE department_id = @department AND ${dateRange} ${order};`),
    ];
    return {
      labels: [kind === "index" ? "Forced base table scan" : "DATEDIFF on indexed column", "Index eligible date range"],
      variants, equivalentRows: sameIds(variants), parameters: { department, day },
      planInstructions: "Use database/benchmark-plans.sql with the inspection login to view actual plan XML.",
    };
  }

  const anchor = (await request().input("anchorOffset", sql.Int, pageOffset - 1)
    .query<BenchmarkRow>(`SELECT ${fields} FROM ${dataset} WHERE department_id = @department ${order}
      OFFSET @anchorOffset ROWS FETCH NEXT 1 ROW ONLY;`)).recordset[0];
  const startingCursor = encodeCursor(anchor);
  if (!anchor || !startingCursor) throw new Error("Benchmark seed is missing");
  const offsetRequest = request().input("skip", sql.Int, pageOffset).input("take", sql.Int, pageSize);
  const keysetRequest = bindCursor(request().input("take", sql.Int, pageSize), decodeCursor(startingCursor));
  const variants = [
    await measureQuery(offsetRequest, `SELECT ${fields} FROM ${dataset}
      WHERE department_id = @department ${order} OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY;`),
    await measureQuery(keysetRequest, keysetQuery),
  ];
  return {
    labels: ["OFFSET", "Keyset"], variants, equivalentRows: sameIds(variants), startingCursor,
    parameters: { department, pageOffset, pageSize },
    planInstructions: "Use database/benchmark-plans.sql with the inspection login to view actual plan XML.",
  };
}

function sameIds(variants: { rows: BenchmarkRow[] }[]) {
  return variants[0].rows.map(row => row.id).join(",") === variants[1].rows.map(row => row.id).join(",");
}

export async function compareExport() {
  const pool = await database();
  const query = `SELECT ${fields} FROM ${dataset} ORDER BY id;`;
  const run = async (mode: "buffered" | "streaming") => {
    const start = performance.now();
    const before = process.memoryUsage();
    let peakHeap = before.heapUsed;
    let peakRss = before.rss;
    const sampleMemory = () => {
      const current = process.memoryUsage();
      peakHeap = Math.max(peakHeap, current.heapUsed);
      peakRss = Math.max(peakRss, current.rss);
    };
    const timer = setInterval(sampleMemory, 15);
    let rowCount = 0;
    let bytes = 0;
    try {
      let rows: AsyncIterable<BenchmarkRow> | BenchmarkRow[];
      if (mode === "buffered") {
        rows = (await pool.request().query<BenchmarkRow>(query)).recordset;
        sampleMemory();
      } else {
        rows = streamQuery(pool.request(), query);
      }
      const csv = csvRows(rows, ["ID", "Department", "Submitted", "Amount"],
        row => [row.id, row.departmentId, row.submittedAt, row.amount], () => { rowCount++; });
      if (mode === "buffered") {
        const chunks: string[] = [];
        for await (const chunk of csv) chunks.push(chunk);
        const document = chunks.join("");
        bytes = Buffer.byteLength(document);
      } else {
        await pipeline(csv, new Writable({
          write(chunk: Buffer, _encoding, done) { bytes += chunk.length; done(); },
        }));
      }
      sampleMemory();
      return { mode, rowCount, bytes, durationMs: performance.now() - start, beforeHeap: before.heapUsed,
        sampledPeakHeap: peakHeap, beforeRss: before.rss, sampledPeakRss: peakRss };
    } finally {
      clearInterval(timer);
    }
  };
  return { variants: [await run("buffered"), await run("streaming")], query };
}

export async function comparePooling() {
  const shared = await database();
  await shared.request().query("SELECT 1 AS value;");
  const reusedMs: number[] = [];
  const freshMs: number[] = [];
  for (let index = 0; index < 5; index++) {
    const pooledStart = performance.now();
    await shared.request().query("SELECT 1 AS value;");
    reusedMs.push(performance.now() - pooledStart);

    const freshStart = performance.now();
    const fresh = new sql.ConnectionPool(sqlConfig());
    try {
      await fresh.connect();
      await fresh.request().query("SELECT 1 AS value;");
    } finally {
      await fresh.close();
    }
    freshMs.push(performance.now() - freshStart);
  }
  return { reusedMs, freshMs, pool: { size: shared.size, available: shared.available, borrowed: shared.borrowed, pending: shared.pending } };
}
