import { describe, expect, it } from "vitest";
import { sessionUserId, signSession } from "../backend/src/modules/auth/session";
import { expenseTotal, newExpense, transitions } from "../backend/src/modules/expenses/model";
import { csvCell } from "../backend/src/modules/exports/csv";
import { percentiles } from "../backend/src/observability/metrics";

describe("business invariants", () => {
  it("keeps cents exact and rejects overflow at the SQL DECIMAL limit", () => {
    expect(expenseTotal([{ amount: "0.10" }, { amount: "0.20" }])).toBe("0.30");
    expect(expenseTotal([{ amount: "99999999999999999.98" }, { amount: "0.01" }])).toBe("99999999999999999.99");
    expect(() => expenseTotal([{ amount: "99999999999999999.99" }, { amount: "0.01" }])).toThrow("DECIMAL");
    expect(newExpense.safeParse({ title: "Taxi", items: [{ description: "Airport", amount: 0.1 }] }).success).toBe(false);
  });

  it("defines all allowed transitions and their actors", () => {
    expect(Object.values(transitions).map(row => [row.role, row.from, row.to])).toEqual([
      ["Employee", "DRAFT", "PENDING_APPROVAL"], ["Manager", "PENDING_APPROVAL", "APPROVED"],
      ["Manager", "PENDING_APPROVAL", "REJECTED"], ["Finance", "APPROVED", "PAID"],
    ]);
  });

  it("rejects invalid and expired JWTs and parses a valid subject", () => {
    expect(sessionUserId("Bearer " + signSession(12))).toBe(12);
    expect(() => sessionUserId("Bearer " + signSession(12, -10))).toThrow("valid session");
    expect(() => sessionUserId("Bearer not-a-token")).toThrow("valid session");
  });

  it("escapes CSV quotes and spreadsheet formulas", () => {
    expect(csvCell('Travel, "taxi"')).toBe('"Travel, ""taxi"""');
    expect(csvCell("  =1+1")).toBe('"\'  =1+1"');
    expect(csvCell("0.30")).toBe('"0.30"');
  });

  it("uses nearest rank and represents missing observations explicitly", () => {
    expect(percentiles([])).toEqual({ sampleCount: 0, p50: null, p95: null, p99: null });
    expect(percentiles([13, 1, 10, 5])).toEqual({ sampleCount: 4, p50: 5, p95: 13, p99: 13 });
  });
});
