import { describe, it, expect } from "vitest";
import { computeContractsProfile } from "./client-contracts-profile";
const L = (id: string, o: any = {}) => ({ id, client_id: "c", amount: 1000, total_amount: 1200, status: "paid", created_at: `2026-01-0${o.d ?? 1}T00:00:00Z`, ...o });
describe("contratos", () => {
  it("separa renovação e renegociação sem contar absorvido como liberado", () => {
    const p = computeContractsProfile("c",
      [L("a"), L("b", { d: 2, renewed_from_loan_id: "a", amount: 1500 }), L("r", { d: 3, renewed_from_loan_id: "b", status: "open" }), L("x", { client_id: "outro" })],
      [{ id: "e", event_type: "renovacao", loan_id: "b", amount_out: 500, metadata: { new_loan_id: "b", renew_paid_amount: 200 } }],
      [{ original_loan_id: "b", new_loan_id: "r", released_to_client: 0, client_paid_amount: 0 }]);
    expect([p.originals, p.renewals, p.renegotiations, p.active, p.settled]).toEqual([1, 1, 1, 1, 0]);
    expect(p.cycles).toHaveLength(1);
    const [, ren, neg] = p.cycles[0].ops;
    expect([ren.kind, ren.released, ren.absorbed, ren.paid]).toEqual(["renovacao", 500, 1000, 200]);
    expect([neg.kind, neg.released, neg.absorbed]).toEqual(["renegociacao", 0, 1000]);
  });
  it("sinaliza renovação sem registro sem inventar", () => {
    const p = computeContractsProfile("c", [L("a"), L("b", { d: 2, renewed_from_loan_id: "a" })], [], []);
    const op = p.cycles[0].ops[1];
    expect([op.released, op.paid, op.absorbed]).toEqual([null, null, null]);
    expect(op.notes.length).toBeGreaterThan(0);
  });
});
describe("ciclos", () => {
  it("separa ciclos e distingue encerrado por renovação de quitado", () => {
    const p = computeContractsProfile("c",
      [L("a"), L("b", { d: 2, renewed_from_loan_id: "a" }), L("z", { d: 5 , status: "open"})], [], []);
    expect(p.cycles).toHaveLength(2);
    const old = p.cycles.find((c) => c.rootId === "a")!;
    expect(old.loanIds).toEqual(["a", "b"]);
    expect(old.situation).toBe("Quitado");
    expect(old.ops[0].closedBy).toBe("renovacao");
    expect(p.cycles.find((c) => c.rootId === "z")!.situation).toBe("Ativo");
    expect(p.settled).toBe(1);
  });
});
import { computePeriodFinancialProfile, computeClientFinancialProfile } from "./client-financial-profile";
describe("período", () => {
  it("usa histórico anterior na apropriação juros-primeiro", () => {
    // 1000 → total 1200; pagou 200 em jan (juros) e 300 em fev: fev = 300 de capital, 0 de juros.
    const input = { clientId: "c", renegotiations: [],
      loans: [{ id: "a", client_id: "c", amount: 1000, total_amount: 1200, remaining_balance: 700, status: "open", created_at: "2026-01-01T00:00:00Z" }],
      events: [
        { id: "1", event_type: "pagamento", loan_id: "a", client_id: "c", amount_in: 200, cash_date: "2026-01-10" },
        { id: "2", event_type: "pagamento", loan_id: "a", client_id: "c", amount_in: 300, cash_date: "2026-02-10" },
      ] };
    const p = computePeriodFinancialProfile(input, { from: "2026-02-01", to: "2026-02-28" });
    expect(p.jurosRecebidos.value).toBe(0);
    expect(p.capitalRecuperado.value).toBe(300);
    expect(p.totalRecebido.value).toBe(300);
    expect(p.capitalTotal.value).toBe(0);
    expect(p.saldoDevedor.value).toBe(700);
    expect(p.percentualJuros.value).toBe(computeClientFinancialProfile(input).percentualJuros.value);
  });
});
