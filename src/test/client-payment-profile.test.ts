import { describe, expect, it } from "vitest";
import { computePaymentProfile as calc, lateDaysBetween } from "@/lib/client-payment-profile";

const L = (p: any = {}) => ({ id: "L1", client_id: "c", status: "open", payment_type: "monthly", created_at: "2026-01-01", ...p });
const I = (id: string, due: string, status: string, p: any = {}) => ({ id, loan_id: "L1", amount: 100, paid_amount: status === "paid" ? 100 : 0, due_date: due, status, is_penalty: false, ...p });
const E = (id: string, inst: string, date: string, status_after = "paid", p: any = {}) => ({ id, event_type: "pagamento", origin: "rota", loan_id: "L1", cash_date: date,
  metadata: { affected_installments: [{ installment_id: inst, amount_applied: 100, status_after }] }, ...p });
const T = "2026-03-10";

describe("Perfil financeiro — pagamentos", () => {
  it("conta no prazo, com atraso, vencidas em aberto e pontualidade", () => {
    const r = calc({ clientId: "c", today: T, loans: [L()],
      installments: [I("a", "2026-01-10", "paid"), I("b", "2026-02-10", "paid"), I("c", "2026-03-01", "overdue", { paid_amount: 40 }), I("d", "2026-04-10", "pending")],
      events: [E("e1", "a", "2026-01-10"), E("e2", "b", "2026-02-15"), E("e3", "c", "2026-03-02", "partial")] });
    expect(r.dueUntilToday).toBe(3);
    expect(r.paidOnTime).toBe(1);
    expect(r.paidLate).toBe(1);
    expect(r.avgLateDays.value).toBe(5);
    expect(r.overdueOpen).toEqual({ count: 1, amount: 60 });
    expect(r.punctuality.value).toBe(33.33);
    expect(r.partialPayments.value).toBe(1);
    expect(r.punctuality.status).toBe("completo");
  });

  it("parcial não conta como paga e estorno é ignorado", () => {
    const r = calc({ clientId: "c", today: T, loans: [L()], installments: [I("a", "2026-01-10", "partial", { paid_amount: 50 })],
      events: [E("e1", "a", "2026-01-09", "paid", { reversed_at: "x" })] });
    expect(r.paidOnTime).toBe(0);
    expect(r.overdueOpen.count).toBe(1);
  });

  it("exclui canceladas, renegociadas, multas e substituídas por renovação", () => {
    const r = calc({ clientId: "c", today: T, loans: [L({ status: "paid" }), L({ id: "L2", renewed_from_loan_id: "L1" })],
      installments: [I("a", "2026-01-10", "cancelled"), I("b", "2026-01-10", "renegotiated"), I("m", "2026-01-10", "paid", { is_penalty: true }),
        I("s", "2026-02-10", "paid"), I("r", "2026-02-11", "paid")],
      events: [E("e", "r", "2026-02-01", "paid", { origin: "renovacao", metadata: { absorbed_by_renewal: 500, affected_installments: [{ installment_id: "r", amount_applied: 100, status_after: "paid" }] } })] });
    expect(r.dueUntilToday).toBe(0);
    expect(r.punctuality.status).toBe("indisponivel");
    expect(r.punctuality.value).toBeNull();
  });

  it("parcela paga sem data confiável sinaliza limitação, sem inventar", () => {
    const r = calc({ clientId: "c", today: T, loans: [L({ is_imported_ongoing: true })], installments: [I("a", "2026-01-10", "paid", { paid_at: "2026-02-01" }), I("b", "2026-02-10", "paid")],
      events: [E("e", "b", "2026-02-10")] });
    expect(r.unknownPaidDate).toBe(1);
    expect(r.punctuality.status).toBe("parcial");
    expect(r.paidOnTime).toBe(1);
  });

  it("diário não conta domingos no atraso", () => {
    // 2026-03-07 sábado → 2026-03-09 segunda = 1 dia (domingo ignorado)
    expect(lateDaysBetween("2026-03-07", "2026-03-09", "daily")).toBe(1);
    expect(lateDaysBetween("2026-03-07", "2026-03-09", "weekly")).toBe(2);
  });
});
