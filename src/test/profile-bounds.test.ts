import { describe, it, expect } from "vitest";
import { computeClientFinancialProfile } from "@/lib/client-financial-profile";

const imp = (o: any = {}) => ({ id: "a", client_id: "c", amount: 1000, total_amount: 1200, remaining_balance: 600, status: "open",
  created_at: "2026-01-01T00:00:00Z", is_imported_ongoing: true, amount_already_paid: 300, ...o });
const pay = (id: string, loan: string, v: number, o: any = {}) => ({ id, event_type: "pagamento", origin: "rota", loan_id: loan, client_id: "c", amount_in: v, cash_date: "2026-02-01", ...o });
const calc = (loans: any[], events: any[]) => computeClientFinancialProfile({ clientId: "c", loans, events, renegotiations: [] });

describe("limites comprováveis", () => {
  it("importado ativo: pagamento normal conhecido é proporcional e o prévio permanece em limites", () => {
    const r = calc([imp()], [pay("1", "a", 300)]); // 300 prévios sem divisão + 300 normais: 50 de juros comprovados
    expect([r.jurosRecebidos.status, r.jurosRecebidos.min, r.jurosRecebidos.max]).toEqual(["parcial", 50, 250]);
    expect([r.capitalRecuperado.min, r.capitalRecuperado.max]).toEqual([350, 550]);
  });
  it("prévio acima do principal comprova juros mínimos e percentual mínimo", () => {
    const r = calc([imp({ amount_already_paid: 1100, remaining_balance: 100 })], []);
    expect([r.jurosRecebidos.min, r.jurosRecebidos.max]).toEqual([100, 200]);
    expect(r.percentualJuros.min).toBe(10);
    expect(r.percentualJuros.status).toBe("parcial");
  });
  it("estorno não conta e centavos são exatos", () => {
    const r = calc([imp({ amount_already_paid: 1000.01 })], [pay("1", "a", 50, { reversed_at: "2026-02-02" })]);
    expect(r.jurosRecebidos.min).toBe(0.01);
  });
  it("desconto: só o recebido efetivo entra nos limites proporcionais", () => {
    const r = calc([imp({ status: "paid", remaining_balance: 0 })], [pay("1", "a", 800)]); // 1100 de 1200, 100 de desconto
    expect([r.jurosRecebidos.min, r.jurosRecebidos.max]).toEqual([133.33, 333.33]);
    expect([r.capitalRecuperado.min, r.capitalRecuperado.max]).toEqual([766.67, 966.67]);
  });
  it("renovação com saldo absorvido propaga a faixa do principal pendente", () => {
    // a: importado, recebido 600 → capital recuperado ∈ [400,600], pendente ∈ [400,600].
    // b: principal 1000, liberado 400, absorvido 600 → base de capital ∈ [800,1000].
    const b = { id: "b", client_id: "c", amount: 1000, total_amount: 1200, remaining_balance: 900, status: "open", created_at: "2026-03-01T00:00:00Z", renewed_from_loan_id: "a" };
    const ev = [pay("1", "a", 300), { id: "r", event_type: "renovacao", loan_id: "b", client_id: "c", amount_out: 400, metadata: { new_loan_id: "b" } }, pay("2", "b", 300)];
    const r = calc([imp({ status: "paid" }), b], ev);
    // Os 300 normais de b são proporcionais à faixa de capital herdado de a.
    expect([r.jurosRecebidos.min, r.jurosRecebidos.max]).toEqual([100, 337.5]);
    expect(r.capitalTotal.value).toBe(1400); // absorvido não é capital novo
  });
  it("resultado exato não ganha limites", () => {
    const r = calc([{ ...imp({ is_imported_ongoing: false, amount_already_paid: 0 }) }], [pay("1", "a", 600)]);
    expect(r.jurosRecebidos.status).toBe("completo");
    expect(r.jurosRecebidos.min).toBeUndefined();
  });
});
