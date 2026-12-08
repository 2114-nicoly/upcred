import { describe, expect, it } from "vitest";
import { buildClientFinancialProfile as financial } from "@/lib/client-financial-profile";
import { buildClientPaymentProfile as payments } from "@/lib/client-payment-profile";
import { buildClientContractsProfile as contracts, filterContractsByPeriod } from "@/lib/client-contracts-profile";
import { prepareProfileZero, zeroCents } from "@/lib/client-profile-zero";
import type { ClientProfileData } from "@/lib/client-profile-data";

const loan = (id = "l", extra: Record<string, any> = {}) => ({ id, client_id: "c", admin_id: "a", worker_id: "w",
  amount: 100, total_amount: 120, remaining_balance: 100, status: "open", payment_type: "weekly",
  loan_date: "2025-12-01", created_at: "2025-12-01T12:00:00Z", ...extra });
const payment = (id: string, cash_date: string, amount_in: number, extra: Record<string, any> = {}) => ({
  id, client_id: "c", admin_id: "a", worker_id: "w", loan_id: "l", event_type: "pagamento", cash_date,
  created_at: cash_date + "T16:00:00Z", amount_in, ...extra });
function fixture(): ClientProfileData {
  return { clientId: "c", loans: [loan(), loan("old", { status: "paid", remaining_balance: 0 })],
    events: [payment("before", "2026-01-01", 20, { created_at: "2026-01-01T10:00:00Z" })],
    installments: [], renegotiations: [], profileZero: {
      activation: { id: "zero", admin_id: "a", financial_date: "2026-01-01", activated_at: "2026-01-01T12:00:00Z",
        source_frontier: { loan_ids: ["l", "old"], event_states: [{ id: "before", reversed_at: null }], renegotiation_ids: [] } },
      snapshots: [{ activation_id: "zero", admin_id: "a", worker_id: "w", client_id: "c", loan_id: "l", initial_condition: {
        loan: loan(), calendar_basis: "current_at_activation", initial_principal_remaining: 100, initial_interest_remaining: 0,
        financial_base: { reconciled: true, contractual_principal: 100, contractual_total: 120, contracted_interest: 20,
          remaining_balance: 100, regular_cash_received: 20, interest_received: 20, capital_recovered: 0,
          installment_paid_total: 20, cash_evidence: "proven" },
        payment_evidence: [payment("before", "2026-01-01", 20, { created_at: "2026-01-01T10:00:00Z" })],
        installments: [
          { id: "old-due", due_date: "2025-12-28", reference_due_date: "2025-12-28", amount: 60, paid_amount: 20,
            status: "partial", is_penalty: false, analytical_money: { amount: 60, paid_amount: 20, remaining_amount: 40 } },
          { id: "next", due_date: "2026-01-02", reference_due_date: "2026-01-02", amount: 60, paid_amount: 0,
            status: "pending", is_penalty: false, analytical_money: { amount: 60, paid_amount: 0, remaining_amount: 60 }, confirmed_advance_amount: 0 },
        ] } }] } };
}

describe("integração analítica do Marco Zero nas três funções existentes", () => {
  it("base inicial inclui apenas ativos capturados e não soma evento anterior outra vez", () => {
    const d = fixture(), f = financial(d);
    expect(f.capitalTotal.value).toBe(100);
    expect(f.totalRecebido.value).toBe(20);
    expect(f.jurosRecebidos.value).toBe(20);
    expect(f.capitalRecuperado.value).toBe(0);
    expect(contracts(d).cycles.flatMap(c => c.loanIds)).toEqual(["l"]);
    expect(payments(d).behavioral?.assessments.map(a => a.obligationId)).toEqual(["next"]);
  });
  it("pontualidade prioriza o dia, mantém dívida anterior e não contamina o vencimento novo", () => {
    const d = fixture(); d.events.push(payment("after", "2026-01-02", 60));
    const p = payments(d);
    expect(p.punctuality.value).toBe(100);
    expect(p.behavioral?.allocations).toEqual([{ eventId: "after", obligationId: "next", date: "2026-01-02", amount: 60 }]);
    expect(financial(d).totalRecebido.value).toBe(80);
    expect(financial(d).capitalRecuperado.value).toBe(60);
  });
  it("excedente recupera pendência inicial antes de antecipar, sem avaliar o atraso pré-zero", () => {
    const d = fixture(); d.events.push(payment("after", "2026-01-02", 100));
    const p = payments(d);
    expect(p.behavioral?.allocations.map(a => [a.obligationId, a.amount])).toEqual([["next", 60], ["old-due", 40]]);
    expect(p.punctuality.value).toBe(100);
    expect(p.dueUntilToday).toBe(1);
  });
  it("recuperação posterior não apaga parcial nem a falta histórica", () => {
    const d = fixture(); d.events.push(payment("partial", "2026-01-02", 25), payment("recover", "2026-01-03", 75));
    const p = payments(d);
    expect(p.punctuality.value).toBe(0);
    expect(p.partialPayments.value).toBe(1);
    expect(p.behavioral?.assessments[0]).toMatchObject({ missingAtDue: 35, recoveredLater: 35, recoveredOn: "2026-01-03" });
  });
  it("mesmo dia usa inventário de identidades, e não a data, para separar pagamentos", () => {
    const d = fixture(); d.events.push(payment("same-day", "2026-01-01", 10));
    expect(financial(d).totalRecebido.value).toBe(30);
    expect(financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" }).totalRecebido.value).toBe(10);
    expect(financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" }).capitalTotal.value).toBe(0);
  });
  it("período separa condição inicial de recebimentos e mantém saldo atual explícito", () => {
    const d = fixture(); d.events.push(payment("jan", "2026-01-02", 10), payment("feb", "2026-02-02", 30));
    const jan = financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" });
    const feb = financial(d, undefined, { from: "2026-02-01", to: "2026-02-28" });
    expect(jan.totalRecebido.value).toBe(10); expect(feb.totalRecebido.value).toBe(30);
    expect(jan.zeroBaseline?.regular_cash_received.value).toBe(20);
    expect(jan.saldoDevedor.value).toBe(100);
    expect(jan.capitalTotal.value).toBe(0);
    expect(jan.capitalRecuperado.value).toBe(10);
  });
  it.each(["2026-01-01T18:00:00Z", "2026-01-15T18:00:00Z", "2026-02-01T18:00:00Z"])("estorno %s mantém regra temporal e divisão nas duas abas", reversed_at => {
    const d = fixture(); d.events.push(payment("post", "2026-01-02", 60, { reversed_at }));
    const period = { from: "2026-01-01", to: "2026-01-31" };
    const valid = reversed_at.startsWith("2026-02");
    expect(financial(d, undefined, period).totalRecebido.value).toBe(valid ? 60 : 0);
    expect(financial(d, undefined, period).capitalRecuperado.value).toBe(valid ? 60 : 0);
    expect(payments(d, undefined, period).paidOnTime).toBe(valid ? 1 : 0);
    expect(financial(d).totalRecebido.value).toBe(20);
  });
  it("estorno de recebimento inicial comprovado concilia apenas a base, sem reconstruir o histórico", () => {
    const d = fixture(); d.events[0].reversed_at = "2026-02-01T12:00:00Z";
    expect(financial(d).totalRecebido.value).toBe(0);
    expect(financial(d).jurosRecebidos.value).toBe(0);
    expect(financial(d).capitalRecuperado.value).toBe(0);
    expect(financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" }).totalRecebido.value).toBe(0);
    expect(contracts(d).cycles[0].ops[0].paid).toBe(0);
  });
  it("multa usa evento separado e operation_id compartilhado sem duplicação", () => {
    const d = fixture(); d.events.push(payment("p", "2026-01-02", 60, { metadata: { operation_id: "op" } }),
      payment("fine", "2026-01-02", 5, { event_type: "recebimento_multa", metadata: { operation_id: "op" } }));
    const f = financial(d);
    expect(f.multasRecebidas.value).toBe(5); expect(f.totalRecebido.value).toBe(85);
    expect(payments(d).behavioral?.allocations.reduce((s, a) => s + a.amount, 0)).toBe(60);
  });
  it("renovação retém ambos os contratos e nunca soma saldo absorvido como capital ou recebimento", () => {
    const d = fixture(); d.loans[0].status = "paid"; d.loans[0].remaining_balance = 0;
    d.loans.push(loan("child", { amount: 90, total_amount: 108, remaining_balance: 78, renewed_from_loan_id: "l",
      loan_date: "2026-01-03", created_at: "2026-01-03T12:00:00Z" }));
    d.events.push(payment("renew-pay", "2026-01-03", 100, { origin: "renovacao", metadata: { renewal_event_id: "renew" } }),
      payment("renew", "2026-01-03", 0, { loan_id: "child", event_type: "renovacao", amount_out: 50,
        metadata: { old_loan_id: "l", new_loan_id: "child", renew_paid_amount: 60 } }), payment("child-pay", "2026-01-04", 30, { loan_id: "child" }));
    const f = financial(d);
    expect(f.capitalTotal.value).toBe(150); expect(f.capitalAdicional.value).toBe(50);
    expect(f.totalRecebido.value).toBe(110); expect(f.jurosRecebidos.value).toBe(38); expect(f.capitalRecuperado.value).toBe(72);
    const c = contracts(d);
    expect(c.cycles[0].loanIds).toEqual(["l", "child"]);
    expect(c.cycles[0].ops[0].closedBy).toBe("renovacao");
    expect(c.cycles[0].ops[0].paid).toBe(80);
    expect(c.cycles[0].ops[1].absorbed).toBe(40);
  });
  it("contrato posterior quitado permanece e ciclos mantêm identidade e número ao filtrar", () => {
    const d = fixture(); d.loans.push(loan("new", { status: "paid", remaining_balance: 0, loan_date: "2026-02-01", created_at: "2026-02-01T12:00:00Z" }));
    const all = contracts(d), cycle = contracts(d, ["l"]);
    expect(all.settled).toBe(1);
    expect(cycle.cycles[0].rootId).toBe("l");
    expect(cycle.cycles[0].stableNumber).toBe(all.cycles.find(c => c.rootId === "l")?.stableNumber);
    const filtered = filterContractsByPeriod(all, { from: "2026-02-01", to: "2026-02-28" });
    expect(filtered.cycles[0].rootId).toBe("new");
    expect(filtered.cycles[0].stableNumber).toBe(2);
  });
  it("valores pré-importação desconhecidos não são reconstruídos nem apresentados como exatos", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    Object.assign(z.snapshots[0].initial_condition.financial_base, { cash_evidence: "unavailable", regular_cash_received: null, interest_received: null, capital_recovered: null });
    z.snapshots[0].initial_condition.initial_principal_remaining = null;
    z.snapshots[0].initial_condition.initial_interest_remaining = null;
    const f = financial(d);
    expect(f.zeroBaseline?.regular_cash_received.value).toBeNull();
    expect(f.totalRecebido.status).not.toBe("completo");
    expect(f.percentualJuros.value).toBeNull();
    expect(f.capitalTotal.value).toBe(100);
  });
  it("renegociação usa somente dinheiro recebido e liberado, mantendo o ciclo", () => {
    const d = fixture();
    d.loans[0].status = "renegotiated";
    d.loans.push(loan("reneg", { amount: 110, total_amount: 132, remaining_balance: 132,
      loan_date: "2026-01-03", created_at: "2026-01-03T12:00:00Z" }));
    d.renegotiations.push({ id: "r", original_loan_id: "l", new_loan_id: "reneg", released_to_client: 20, client_paid_amount: 10,
      created_at: "2026-01-03T16:00:00Z" });
    d.events.push(payment("paid", "2026-01-03", 100, { origin: "renegociacao", metadata: { client_paid_amount: 10 } }));
    expect(financial(d).totalRecebido.value).toBe(30);
    expect(financial(d).capitalTotal.value).toBe(120);
    expect(contracts(d).cycles[0].loanIds).toEqual(["l", "reneg"]);
    expect(contracts(d).cycles[0].ops[0].closedBy).toBe("renegociacao");
    expect(contracts(d).cycles[0].ops[1].absorbed).toBe(90);
  });
  it("antecipação comprovada inicial evita atraso sem contar novamente dinheiro", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    const next = z.snapshots[0].initial_condition.installments[1];
    Object.assign(next, { confirmed_advance_amount: 60, analytical_money: { amount: 60, paid_amount: 60, remaining_amount: 0 } });
    expect(payments(d).paidOnTime).toBe(1);
    expect(payments(d).behavioral?.allocations).toEqual([]);
    expect(financial(d).totalRecebido.value).toBe(20);
  });
  it("valor já pago na ativação é condição inicial mesmo sem detalhe anterior", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    z.snapshots[0].initial_condition.installments[1].analytical_money.paid_amount = 10;
    z.snapshots[0].initial_condition.installments[1].confirmed_advance_amount = null;
    (z.snapshots[0].initial_condition.financial_base as any).reconciled = false;
    expect(payments(d).punctuality.status).not.toBe("indisponivel");
    expect(payments(d).unknownPaidDate).toBe(0);
    expect(payments(d).behavioral?.assessments[0].anticipated).toBe(10);
  });
  it("não classifica dia da ativação ou dia aberto como atraso", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    z.snapshots[0].initial_condition.installments[1].reference_due_date = "2026-01-01";
    expect(payments(d).dueUntilToday).toBe(0);
    expect(payments(d).punctuality.value).toBeNull();
  });
  it("não deixa que data corrente alterada sobrescreva calendário congelado", () => {
    const d = fixture(); d.installments.push({ id: "next", loan_id: "l", due_date: "2030-01-01", paid_amount: 60, status: "paid" });
    expect(payments(d).behavioral?.assessments[0].dueDate).toBe("2026-01-02");
    expect(payments(d).paidOnTime).toBe(0);
  });
  it("estorno de antecipação inicial comprovada respeita a data final, sem criar dinheiro", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    const next = z.snapshots[0].initial_condition.installments[1];
    Object.assign(next, { confirmed_advance_amount: 60, analytical_money: { amount: 60, paid_amount: 60, remaining_amount: 0 } });
    const evidence = z.snapshots[0].initial_condition.payment_evidence[0];
    evidence.amount_in = 60; evidence.metadata = { affected_installments: [{ installment_id: "next", amount_applied: 60 }] };
    d.events[0].reversed_at = "2026-02-01T12:00:00Z";
    expect(payments(d, undefined, { from: "2026-01-01", to: "2026-01-31" }).paidOnTime).toBe(1);
    expect(payments(d).paidOnTime).toBe(0);
    expect(payments(d).behavioral?.assessments[0].missingAtDue).toBe(60);
  });
  it("vencimento do dia aberto e futuro não entra no percentual", () => {
    const d = fixture(), z = d.profileZero;
    if (!z) throw new Error("fixture");
    z.snapshots[0].initial_condition.installments[1].reference_due_date = "2030-01-01";
    const p = payments(d);
    expect(p.dueUntilToday).toBe(0); expect(p.overdueOpen.count).toBe(0);
    expect(p.punctuality.value).toBeNull();
  });
  it("um centavo restante continua obrigação parcial, sem arredondar para quitada", () => {
    const d = fixture(); d.events.push(payment("partial", "2026-01-02", 59.99));
    expect(payments(d).behavioral?.assessments[0].missingAtDue).toBe(0.01);
    expect(payments(d).partialPayments.value).toBe(1);
    expect(payments(d).paidOnTime).toBe(0);
  });
  it("desconto não vira recebimento, absorção, antecipação ou pontualidade inventada", () => {
    const d = fixture(); d.events.push(payment("discount", "2026-01-02", 50, { metadata: { discount_amount: 10 } }));
    expect(financial(d).totalRecebido.value).toBe(70);
    expect(financial(d).capitalRecuperado.value).toBe(50);
    expect(payments(d).punctuality.status).toBe("indisponivel");
  });
  it("período anterior ao marco não recebe capital nem valores iniciais", () => {
    const f = financial(fixture(), undefined, { from: "2025-12-01", to: "2025-12-31" });
    expect(f.capitalTotal.value).toBe(0); expect(f.totalRecebido.value).toBe(0);
  });
  it("identidade posterior prevalece sobre timestamp antigo de transação aguardando a barreira", () => {
    const d = fixture(); d.events.push(payment("new-id", "2026-01-02", 10, { created_at: "2025-12-31T10:00:00Z" }));
    expect(financial(d).totalRecebido.value).toBe(30);
    expect(payments(d).behavioral?.allocations.reduce((s, a) => s + a.amount, 0)).toBe(10);
  });
  it("importação posterior não fabrica liberação ou recebimento anterior sem fotografia", () => {
    const d = fixture(); d.loans.push(loan("import", { is_imported_ongoing: true, amount_already_paid: 99,
      loan_date: "2026-01-03", created_at: "2026-01-03T12:00:00Z" }));
    const f = financial(d);
    expect(f.capitalTotal.value).toBe(100); expect(f.capitalTotal.status).toBe("parcial");
    expect(f.totalRecebido.value).toBe(20);
    expect(contracts(d).cycles.find(c => c.rootId === "import")?.ops[0].released).toBeNull();
  });
  it("duplicatas exatas não somam duas vezes; operação divergente é rejeitada", () => {
    const d = fixture(); const e = payment("p", "2026-01-02", 10, { metadata: { operation_id: "op" } });
    d.events.push(e, { ...e }); expect(financial(d).totalRecebido.value).toBe(30);
    d.events.push({ ...e, id: "duplicate" }); expect(() => financial(d)).toThrow("duplicado");
  });
  it("escopo estrangeiro não entra em nenhuma aba", () => {
    const d = fixture(); d.loans.push(loan("foreign", { admin_id: "b", amount: 10000, created_at: "2026-01-03T12:00:00Z" }));
    d.events.push(payment("foreign", "2026-01-02", 999, { admin_id: "b" }));
    expect(financial(d).capitalTotal.value).toBe(100); expect(financial(d).totalRecebido.value).toBe(20);
    expect(contracts(d).originals).toBe(1);
    d.loans[0].worker_id = "other"; expect(() => financial(d)).toThrow("trabalhador");
  });
  it("datas inválidas não retornam valores de outro período", () => {
    expect(() => financial(fixture(), undefined, { from: "2026-02-30", to: "2026-03-31" })).toThrow("inválido");
    expect(payments(fixture(), undefined, { from: "2026-02-30", to: "2026-03-31" }).punctuality.value).toBeNull();
  });
  it("preserva fontes e o caminho atual quando não há contexto nem ativação", () => {
    const d = fixture(), before = JSON.stringify(d);
    financial(d); payments(d); contracts(d); expect(JSON.stringify(d)).toBe(before);
    delete d.profileZero;
    expect(financial(d).capitalTotal.value).toBe(200);
    expect(contracts(d).originals).toBe(2);
    expect(payments(d).behavioral).toBeUndefined();
  });
  it.each([["12698.4000000000001", 1269840], ["2560.8599999999997", 256086], ["524.6800000000001", 52468], ["20.005", 2001]])("projeta %s com precisão decimal sem alterar o original", (raw, cents) => {
    expect(zeroCents(raw)).toBe(cents);
  });
  it("inventário inicial prevalece sobre datas retroativas de contratos posteriores", () => {
    const d = fixture(); d.loans.push(loan("new", { created_at: "2026-01-02T16:00:00Z", loan_date: "2025-12-01" }));
    expect(prepareProfileZero(d).loans.map(l => l.id)).toEqual(["l", "new"]);
  });
});
describe("Marco Zero — novas operações por identidade, inclusive retroativas", () => {
  it("pagamento novo com data anterior ao Marco Zero conta no acumulado e no período, sem duplicar", () => {
    const d = fixture(); d.events.push(payment("retro", "2025-12-30", 40, { created_at: "2026-01-05T10:00:00Z" }));
    const f = financial(d);
    expect(f.totalRecebido.value).toBe(60);
    expect(f.totalRecebido.status).toBe("completo");
    expect(financial(d, undefined, { from: "2025-12-01", to: "2025-12-31" }).totalRecebido.value).toBe(40);
    expect(financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" }).totalRecebido.value).toBe(0);
  });
  it("retroativo quita pendência inicial sem avaliar atraso anterior e sem bloquear a pontualidade", () => {
    const d = fixture(); d.events.push(payment("retro", "2025-12-30", 40), payment("after", "2026-01-02", 60));
    const p = payments(d);
    expect(p.behavioral?.allocations.map(a => [a.obligationId, a.amount])).toEqual([["old-due", 40], ["next", 60]]);
    expect(p.punctuality.value).toBe(100);
    expect(p.punctuality.status).toBe("completo");
    expect(p.dueUntilToday).toBe(1);
  });
  it("estorno de pagamento retroativo remove o valor", () => {
    const d = fixture(); d.events.push(payment("retro", "2025-12-30", 40, { reversed_at: "2026-01-06T10:00:00Z" }));
    expect(financial(d).totalRecebido.value).toBe(20);
  });
});
