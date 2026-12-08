import { describe, it, expect } from "vitest";
import { computeDataCoverage } from "@/lib/client-data-coverage";

const base = (over: any = {}) => ({ clientId: "c", loans: [], events: [], renegotiations: [], installments: [], ...over });
const pay = (loan: string, date: string, detailed = true) => ({ event_type: "pagamento", loan_id: loan, cash_date: date, created_at: `${date}T10:00:00`, metadata: detailed ? { affected_installments: [] } : {} });

describe("computeDataCoverage", () => {
  it("detailed date starts after the last undetailed payment, per client", () => {
    const c = computeDataCoverage(base({
      loans: [{ id: "a", loan_date: "2025-01-05", created_at: "2025-01-05" }],
      events: [pay("a", "2025-01-10"), pay("a", "2025-02-01", false), pay("a", "2025-03-01")],
    }));
    expect(c.firstLoanDate).toBe("2025-01-05");
    expect(c.detailedSince).toBe("2025-03-01");
    expect(c.undetailedEvents).toBe(1);
  });
  it("imported prepaid loan: detail cannot start before import and is flagged", () => {
    const c = computeDataCoverage(base({
      loans: [{ id: "a", loan_date: "2024-06-01", created_at: "2025-04-01T00:00:00", is_imported_ongoing: true, amount_already_paid: 300 }],
      events: [pay("a", "2025-03-20")],
    }));
    expect(c.importDate).toBe("2025-04-01");
    expect(c.detailedSince).toBe("2025-04-01");
    expect(c.prepaidImportedLoans).toBe(1);
  });
  it("no detailed payments means no reliable date", () => {
    const c = computeDataCoverage(base({ loans: [{ id: "a", loan_date: "2025-01-01", created_at: "2025-01-01" }], events: [pay("a", "2025-01-02", false)] }));
    expect(c.detailedSince).toBeNull();
  });
});
