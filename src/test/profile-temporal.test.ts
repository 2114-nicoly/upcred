import { describe, it, expect } from "vitest";
import { computePeriodFinancialProfile } from "@/lib/client-financial-profile";
import { stateAsOf, computePaymentProfile } from "@/lib/client-payment-profile";

const loan = { id: "a", client_id: "c", amount: 1000, total_amount: 1200, remaining_balance: 600, status: "open", is_imported_ongoing: true,
  created_at: "2026-08-08T02:00:00Z", loan_date: "2026-08-13" };
const pay = (id: string, d: string, o: any = {}) => ({ id, event_type: "pagamento", origin: "rota", loan_id: "a", client_id: "c", amount_in: 300,
  cash_date: d, created_at: `${d}T18:00:00Z`, metadata: { affected_installments: [] }, ...o });

describe("pagamento anterior à data do contrato", () => {
  it("confiável: conta na data do pagamento, capital continua na data do contrato", () => {
    const input = { clientId: "c", loans: [loan], renegotiations: [], events: [pay("1", "2026-08-10")] };
    const p = computePeriodFinancialProfile(input, { from: "2026-08-01", to: "2026-08-12" });
    expect(p.totalRecebido.value).toBe(300);
    expect(p.capitalTotal.value).toBe(0);
    const q = computePeriodFinancialProfile(input, { from: "2026-08-13", to: "2026-08-31" });
    expect(q.totalRecebido.value).toBe(0);
    expect(q.capitalTotal.value).toBe(1000);
  });
  it("sem vínculo confiável: data do contrato e sinalizado", () => {
    const input = { clientId: "c", loans: [loan], renegotiations: [], events: [pay("1", "2026-08-10", { metadata: {} })] };
    const p = computePeriodFinancialProfile(input, { from: "2026-08-13", to: "2026-08-31" });
    expect(p.totalRecebido.value).toBe(300);
    expect(p.totalRecebido.status).toBe("parcial");
    expect(p.totalRecebido.notes[0]).toMatch(/anterior ao contrato/);
  });
});

describe("situação das parcelas na data final", () => {
  const L = { id: "a", client_id: "c", status: "open", payment_type: "weekly", created_at: "2026-01-01T00:00:00Z" };
  const I = (id: string, due: string, status: string, paid: number) => ({ id, loan_id: "a", amount: 100, paid_amount: paid, due_date: due, status, is_penalty: false });
  const E = (id: string, d: string, inst: string, after: string, amt: number, rev?: string) => ({ id, event_type: "pagamento", loan_id: "a", cash_date: d, reversed_at: rev ?? null,
    metadata: { affected_installments: [{ installment_id: inst, status_after: after, amount_applied: amt }] } });
  it("paga depois do período fica em aberto; estorno posterior não apaga pagamento da época", () => {
    const at = stateAsOf({ loans: [L],
      installments: [I("x", "2026-01-10", "paid", 100), I("y", "2026-01-12", "pending", 0)],
      events: [E("1", "2026-02-05", "x", "paid", 100), E("2", "2026-01-12", "y", "paid", 100, "2026-02-10T00:00:00Z")] },
      "2026-01-31", new Map([["a", "2026-01-01"]]));
    const r = computePaymentProfile({ clientId: "c", today: "2026-01-31", ...at });
    expect(r.paidOnTime).toBe(1);
    expect(r.overdueOpen.count).toBe(1);
    expect(r.overdueOpen.amount).toBe(100);
  });
  it("parcial na data", () => {
    const at = stateAsOf({ loans: [L], installments: [I("x", "2026-01-10", "paid", 100)],
      events: [E("1", "2026-01-20", "x", "partial", 40), E("2", "2026-02-05", "x", "paid", 60)] }, "2026-01-31", new Map([["a", "2026-01-01"]]));
    const r = computePaymentProfile({ clientId: "c", today: "2026-01-31", ...at });
    expect(r.overdueOpen.amount).toBe(60);
  });
});

describe("situação histórica indisponível", () => {
  it("parcela paga sem detalhe e sem data fica fora, não como paga", () => {
    const L = { id: "a", client_id: "c", status: "open", payment_type: "weekly", created_at: "2026-01-01T00:00:00Z" };
    const at = stateAsOf({ loans: [L], events: [],
      installments: [{ id: "x", loan_id: "a", amount: 100, paid_amount: 100, due_date: "2026-01-10", status: "paid", is_penalty: false, paid_at: null }] },
      "2026-01-31", new Map([["a", "2026-01-01"]]));
    expect(at.installments).toHaveLength(0);
    expect(at.historicalUnknown).toBe(1);
  });
});
