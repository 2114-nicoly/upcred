import { describe, expect, it } from "vitest";
import { fetchAllPages } from "@/pages/DailyCashPage";

const rows = Array.from({ length: 2350 }, (_, i) => ({ id: `p${i}` }));
const page = (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null });

describe("multas pendentes paginadas", () => {
  it("traz mais de 100 multas sem duplicar ou omitir", async () => {
    const all = await fetchAllPages(page, 1000);
    expect(all).toHaveLength(2350);
    expect(new Set(all.map((r) => r.id)).size).toBe(2350);
  });
  it("traz exatamente 150 multas", async () => {
    const few = rows.slice(0, 150);
    const all = await fetchAllPages((f, t) => Promise.resolve({ data: few.slice(f, t + 1), error: null }), 100);
    expect(all).toHaveLength(150);
  });
  it("erro em qualquer página rejeita tudo", async () => {
    await expect(fetchAllPages((f, t) => Promise.resolve(f >= 1000 ? { data: null, error: new Error("x") } : { data: rows.slice(f, t + 1), error: null }), 1000)).rejects.toThrow("x");
  });
});
