import { describe, expect, it } from "vitest";
import { computeClientFinancialProfile as calc, computePeriodFinancialProfile, type ProfileLoan, type ProfileEvent } from "@/lib/client-financial-profile";

const C = "c1";
const loan = (p: Partial<ProfileLoan> & { id: string }): ProfileLoan => ({
  client_id: C, amount: 1000, total_amount: 1200, remaining_balance: 0, status: "paid",
  created_at: "2026-01-01", ...p,
});
let seq = 0;
const pay = (loan_id: string, v: number, extra: Partial<ProfileEvent> = {}): ProfileEvent => ({
  id: `e${++seq}`, event_type: "pagamento", origin: "rota", client_id: C, loan_id, amount_in: v, ...extra,
});

describe("Perfil Financeiro do Cliente", () => {
  it("1. empréstimo simples quitado: quitação integral preserva a composição do contrato", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1" })], events: [pay("L1", 700), pay("L1", 500)], renegotiations: [] });
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.jurosRecebidos.value).toBe(200);
    expect(p.capitalRecuperado.value).toBe(1000);
    expect(p.totalRecebido.value).toBe(1200);
    expect(p.percentualJuros.value).toBe(20);
    expect(p.jurosRecebidos.status).toBe("completo");
  });

  it("2. renovação: absorvido não é recebido nem capital novo; juros rolados seguem juros", () => {
    const L2 = loan({ id: "L2", amount: 1400, total_amount: 1680, renewed_from_loan_id: "L1", status: "open", remaining_balance: 1680, created_at: "2026-02-01" });
    const ren: ProfileEvent = { id: "R", event_type: "renovacao", client_id: C, loan_id: "L2", amount_out: 400,
      metadata: { new_loan_id: "L2", renew_paid_amount: 200, renew_absorbed_amount: 1000 } };
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), L2],
      events: [ren, pay("L1", 200, { origin: "renovacao", metadata: { renewal_event_id: "R" } })], renegotiations: [] });
    expect(p.capitalOriginal.value).toBe(1000);
    expect(p.capitalAdicional.value).toBe(400);
    expect(p.capitalTotal.value).toBe(1400);
    expect(p.totalRecebido.value).toBe(200);
    expect(p.jurosRecebidos.value).toBe(200);
    expect(p.capitalRecuperado.value).toBe(0);
    expect(p.saldoDevedor.value).toBe(1680);
  });

  it("2b. renovação no formato antigo desconta o absorvido do pagamento", () => {
    const L2 = loan({ id: "L2", amount: 1000, total_amount: 1200, renewed_from_loan_id: "L1", created_at: "2026-02-01" });
    const ren: ProfileEvent = { id: "R", event_type: "renovacao", client_id: C, loan_id: "L2", amount_out: 300, metadata: {} };
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), L2],
      events: [ren, pay("L1", 1200, { origin: "renovacao" })], renegotiations: [] });
    // absorvido = 1000 − 300 = 700 → recebido de fato = 500
    expect(p.totalRecebido.value).toBe(500);
  });

  it("2c. renovação sem vínculo no pagamento usa o valor pago gravado na renovação", () => {
    const L2 = loan({ id: "L2", amount: 1000, total_amount: 1300, renewed_from_loan_id: "L1", status: "open", remaining_balance: 1300, created_at: "2026-02-01" });
    const ren: ProfileEvent = { id: "R", event_type: "renovacao", client_id: C, loan_id: "L2", amount_out: 0,
      metadata: { renew_paid_amount: 300, renew_absorbed_amount: 1000 } };
    const p = calc({ clientId: C, loans: [loan({ id: "L1", total_amount: 1300 }), L2],
      events: [ren, pay("L1", 300, { origin: "renovacao" })], renegotiations: [] });
    expect(p.totalRecebido.value).toBe(300);
    expect(p.jurosRecebidos.value).toBe(300);
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.totalRecebido.status).toBe("completo");
  });

  it("3. desconto na quitação reduz capital recuperado, não os juros", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1" })], events: [pay("L1", 900, { origin: "quitacao" })], renegotiations: [] });
    expect(p.jurosRecebidos.value).toBe(200);
    expect(p.capitalRecuperado.value).toBe(700);
  });

  it("4. estorno é ignorado sem duplicar", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1", status: "open", remaining_balance: 1100 })],
      events: [pay("L1", 100), pay("L1", 100, { reversed_at: "2026-01-02" })], renegotiations: [] });
    expect(p.totalRecebido.value).toBe(100);
    expect(p.jurosRecebidos.value).toBe(16.67);
    expect(p.capitalRecuperado.value).toBe(83.33);
  });

  it("5. renegociação sem dinheiro liberado não aumenta o capital", () => {
    const L2 = loan({ id: "L2", amount: 1000, total_amount: 1100, status: "open", remaining_balance: 1100, created_at: "2026-02-01" });
    const p = calc({ clientId: C, loans: [loan({ id: "L1", status: "renegotiated" }), L2], events: [],
      renegotiations: [{ original_loan_id: "L1", new_loan_id: "L2", released_to_client: 0 }] });
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.saldoDevedor.value).toBe(1100);
  });

  it("6. importado com valor pago antes: entra no total, juros parciais", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1", is_imported_ongoing: true, amount_already_paid: 120, status: "open", remaining_balance: 1080 })],
      events: [pay("L1", 60)], renegotiations: [] });
    expect(p.totalRecebido.value).toBe(180);
    expect(p.totalRecebido.status).toBe("parcial");
    expect(p.jurosRecebidos.status).toBe("parcial");
  });

  it("7. centavos exatos e multas separadas dos juros", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1", amount: 390, total_amount: 468.01 })],
      events: [pay("L1", 0.1), pay("L1", 0.2), { id: "m", event_type: "recebimento_multa", client_id: C, loan_id: "L1", amount_in: 10.05 }], renegotiations: [] });
    expect(p.jurosRecebidos.value).toBe(0.05);
    expect(p.capitalRecuperado.value).toBe(0.25);
    expect(p.multasRecebidas.value).toBe(10.05);
    expect(p.totalRecebido.value).toBe(10.35);
  });

  it("8. isolamento: ignora contratos e eventos de outro cliente; cancelados não contam", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), loan({ id: "X", client_id: "outro" }), loan({ id: "K", status: "cancelled" })],
      events: [pay("X", 999, { client_id: "outro" })], renegotiations: [] });
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.totalRecebido.value).toBe(0);
  });

  it("9. pagamento sem contrato fica de fora e marca parcial; sem capital = indisponível", () => {
    const p = calc({ clientId: C, loans: [], events: [pay(null as any, 50)], renegotiations: [] });
    expect(p.totalRecebido.status).toBe("parcial");
    expect(p.totalRecebido.value).toBe(0);
    expect(p.percentualJuros.status).toBe("indisponivel");
  });

  it("Cássio: R$ 1.020 normais em R$ 1.000 + R$ 200 de juros = R$ 170 de juros e R$ 850 de capital", () => {
    const p = calc({ clientId: C, loans: [loan({ id: "L1", status: "open", remaining_balance: 180 })],
      events: [pay("L1", 600), pay("L1", 420)], renegotiations: [] });
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.totalRecebido.value).toBe(1020);
    expect(p.jurosRecebidos.value).toBe(170);
    expect(p.capitalRecuperado.value).toBe(850);
    expect(p.saldoDevedor.value).toBe(180);
    expect(p.percentualJuros.value).toBe(17);
  });

  it("duas renovações com R$ 300 só de juros somam R$ 600, sem capital novo ou recebimento absorvido", () => {
    const L2 = loan({ id: "L2", renewed_from_loan_id: "L1", created_at: "2026-02-01" });
    const L3 = loan({ id: "L3", renewed_from_loan_id: "L2", status: "open", remaining_balance: 1200, created_at: "2026-03-01" });
    const events: ProfileEvent[] = [
      { id: "R2", event_type: "renovacao", client_id: C, loan_id: "L2", amount_out: 0, metadata: { new_loan_id: "L2", renew_paid_amount: 300 } },
      pay("L1", 300, { origin: "renovacao", metadata: { renewal_event_id: "R2" } }),
      { id: "R3", event_type: "renovacao", client_id: C, loan_id: "L3", amount_out: 0, metadata: { new_loan_id: "L3", renew_paid_amount: 300 } },
      pay("L2", 300, { origin: "renovacao", metadata: { renewal_event_id: "R3" } }),
    ];
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), L2, L3], events, renegotiations: [] });
    expect(p.capitalTotal.value).toBe(1000);
    expect(p.capitalAdicional.value).toBe(0);
    expect(p.totalRecebido.value).toBe(600);
    expect(p.jurosRecebidos.value).toBe(600);
    expect(p.capitalRecuperado.value).toBe(0);
    expect(p.percentualJuros.value).toBe(60);
  });

  it("período deduz a divisão acumulada anterior sem duplicar juros ou capital", () => {
    const input = { clientId: C, loans: [loan({ id: "L1", status: "open", remaining_balance: 180 })],
      events: [pay("L1", 600, { cash_date: "2026-01-10" }), pay("L1", 420, { cash_date: "2026-02-10" })], renegotiations: [] };
    const p = computePeriodFinancialProfile(input, { from: "2026-02-01", to: "2026-02-28" });
    expect(p.totalRecebido.value).toBe(420);
    expect(p.jurosRecebidos.value).toBe(70);
    expect(p.capitalRecuperado.value).toBe(350);
    expect(p.percentualJuros.value).toBe(17);
  });
});

describe("Capital de referência por ciclo", () => {
  const renewal = (id: string, newId: string, out: number, paid: number): ProfileEvent =>
    ({ id, event_type: "renovacao", client_id: C, loan_id: newId, amount_out: out, metadata: { new_loan_id: newId, renew_paid_amount: paid } });
  const chain = (released2: number, amount2: number) => {
    // L1: R$ 1.000 + 200 de juros; cliente paga R$ 600 normais (500 capital + 100 juros) e renova.
    const L2 = loan({ id: "L2", amount: amount2, total_amount: amount2 * 1.2, renewed_from_loan_id: "L1", status: "open", created_at: "2026-02-01" });
    return calc({ clientId: C, loans: [loan({ id: "L1" }), L2],
      events: [pay("L1", 600), renewal("R", "L2", released2, 0)], renegotiations: [] });
  };
  it("renovação com reposição do capital recuperado mantém a referência", () => {
    const p = chain(500, 1100); // 500 de capital pendente + 100 de juros incorporados + 500 liberados
    expect(p.capitalTotal.value).toBe(1500);
    expect(p.capitalReferencia.value).toBe(1000);
    expect(p.capitalReferencia.status).toBe("completo");
    expect(p.percentualJuros.value).toBe(10); // 100 de juros / 1.000
  });
  it("renovação por valor menor mantém a referência; aumento real soma só o excedente", () => {
    expect(chain(200, 800).capitalReferencia.value).toBe(1000);
    expect(chain(700, 1300).capitalReferencia.value).toBe(1200); // 500 pendentes + 700 novos
  });
  it("juros incorporados não aumentam a referência e ciclos independentes somam", () => {
    const L2 = loan({ id: "L2", amount: 1200, total_amount: 1440, renewed_from_loan_id: "L1", status: "paid", created_at: "2026-02-01" });
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), L2, loan({ id: "N", amount: 300, total_amount: 360, created_at: "2026-03-01" })],
      events: [renewal("R", "L2", 0, 0)], renegotiations: [] });
    expect(p.capitalReferencia.value).toBe(1300); // 1.000 (dívida de 1.200 incorporada não conta) + 300
  });
  it("exemplo: R$ 500 de juros em renovações sobre R$ 1.000 = 50%", () => {
    const loans = [loan({ id: "L1" })]; const events: ProfileEvent[] = [];
    for (let i = 2; i <= 6; i++) {
      loans.push(loan({ id: `L${i}`, renewed_from_loan_id: `L${i - 1}`, created_at: `2026-0${i}-01` }));
      events.push(renewal(`R${i}`, `L${i}`, 0, 100), pay(`L${i - 1}`, 100, { origin: "renovacao", metadata: { renewal_event_id: `R${i}` } }));
    }
    const p = calc({ clientId: C, loans, events, renegotiations: [] });
    expect(p.capitalReferencia.value).toBe(1000);
    expect(p.jurosRecebidos.value).toBe(500);
    expect(p.percentualJuros.value).toBe(50);
  });
  it("aumento sem composição comprovada não é inventado: referência anterior, sinalizada", () => {
    const L2 = loan({ id: "L2", amount: 1500, total_amount: 1800, renewed_from_loan_id: "L1", status: "open", created_at: "2026-02-01" });
    const p = calc({ clientId: C, loans: [loan({ id: "L1" }), L2], events: [], renegotiations: [] });
    expect(p.capitalReferencia.value).toBe(1000);
    expect(p.capitalReferencia.status).toBe("parcial");
  });
  it("renovação estornada (evento revertido e contrato cancelado) não altera a referência", () => {
    const L2 = loan({ id: "L2", amount: 1300, total_amount: 1560, renewed_from_loan_id: "L1", status: "cancelled", created_at: "2026-02-01" });
    const p = calc({ clientId: C, loans: [loan({ id: "L1", status: "open" }), L2],
      events: [{ ...renewal("R", "L2", 700, 0), reversed_at: "2026-02-02" }], renegotiations: [] });
    expect(p.capitalReferencia.value).toBe(1000);
  });
  it("período: só o aumento de referência ocorrido no período", () => {
    const L2 = loan({ id: "L2", amount: 1300, total_amount: 1560, renewed_from_loan_id: "L1", status: "open", created_at: "2026-02-01", loan_date: "2026-02-01" });
    const input = { clientId: C, loans: [loan({ id: "L1", loan_date: "2026-01-01" }), L2],
      events: [pay("L1", 600, { cash_date: "2026-01-15" }), { ...renewal("R", "L2", 700, 0), cash_date: "2026-02-01" }], renegotiations: [] };
    expect(computePeriodFinancialProfile(input, { from: "2026-02-01", to: "2026-02-28" }).capitalReferencia.value).toBe(200);
  });
});
