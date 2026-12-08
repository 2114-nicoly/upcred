import { describe, it, expect } from "vitest";
import { computeClientFinancialProfile, computePeriodFinancialProfile } from "@/lib/client-financial-profile";

const imp = (o: any = {}) => ({ id: "a", client_id: "c", amount: 700, total_amount: 840, remaining_balance: 0, status: "paid",
  created_at: "2026-07-13T00:00:00Z", is_imported_ongoing: true, amount_already_paid: 560, ...o });
const pay = (id: string, loan: string, v: number, o: any = {}) => ({ id, event_type: "pagamento", origin: "rota", loan_id: loan, client_id: "c", amount_in: v, cash_date: "2026-07-14", created_at: "2026-07-14T10:00:00Z", ...o });

describe("importados quitados em dinheiro", () => {
  it("juros = total − principal quando prévio + recebido = total", () => {
    const r = computeClientFinancialProfile({ clientId: "c", loans: [imp()], renegotiations: [], events: [pay("1", "a", 280)] });
    expect([r.jurosRecebidos.value, r.capitalRecuperado.value, r.jurosRecebidos.status]).toEqual([140, 700, "completo"]);
  });
  it("com desconto (recebido < total) continua parcial", () => {
    const r = computeClientFinancialProfile({ clientId: "c", loans: [imp()], renegotiations: [], events: [pay("1", "a", 250)] });
    expect(r.jurosRecebidos.status).toBe("parcial");
  });
  it("pagamento estornado não conta", () => {
    const r = computeClientFinancialProfile({ clientId: "c", loans: [imp()], renegotiations: [], events: [pay("1", "a", 280, { reversed_at: "2026-07-15" })] });
    expect(r.jurosRecebidos.status).toBe("parcial");
  });
  it("ainda ativo continua parcial", () => {
    const r = computeClientFinancialProfile({ clientId: "c", loans: [imp({ status: "open", remaining_balance: 280 })], renegotiations: [], events: [] });
    expect(r.jurosRecebidos.status).toBe("parcial");
  });
  it("renovação sem saldo absorvido é independente do anterior incompleto", () => {
    const loans = [imp({ status: "paid" }), { id: "b", client_id: "c", amount: 700, total_amount: 840, remaining_balance: 0, status: "paid", created_at: "2026-07-15T00:00:00Z", renewed_from_loan_id: "a" }];
    const events = [{ id: "r", event_type: "renovacao", loan_id: "b", client_id: "c", amount_out: 700, metadata: { new_loan_id: "b" }, cash_date: "2026-07-15" }, pay("2", "b", 840)];
    const r = computeClientFinancialProfile({ clientId: "c", loans, renegotiations: [], events });
    // "a" sem pagamento posterior (prévio 560 < 840): parcial; "b" calculado sozinho: 140 de juros.
    expect(r.jurosRecebidos.value).toBe(140);
    expect(r.capitalRecuperado.value).toBe(700);
  });
  it("período não recebe juros reconstruídos sem data conhecida", () => {
    const input = { clientId: "c", loans: [imp()], renegotiations: [], events: [pay("1", "a", 280)] };
    const p = computePeriodFinancialProfile(input, { from: "2026-07-01", to: "2026-07-31" });
    expect(p.jurosRecebidos.status).toBe("parcial");
    expect(p.totalRecebido.value).toBe(840);
  });
});
