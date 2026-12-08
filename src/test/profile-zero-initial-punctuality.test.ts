import { describe, expect, it, vi, afterEach } from "vitest";
import { buildClientPaymentProfile as payments } from "@/lib/client-payment-profile";
import { buildClientFinancialProfile as financial } from "@/lib/client-financial-profile";
import { behavioralPresentation } from "@/lib/profile-zero-presentation";
import { zeroUiFixture, uiReceipt, loanId } from "./fixtures/profile-zero-ui";

function fixture() {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-04T12:00:00Z"));
  const d = zeroUiFixture();
  const s = d.profileZero?.snapshots[0];
  if (!s) throw new Error("Fotografia ausente");
  s.initial_condition.installments.unshift({ id: "paid", due_date: "2025-12-20", amount: 60,
    paid_amount: 60, status: "paid", analytical_money: { amount: 60, paid_amount: 60, remaining_amount: 0 } });
  return d;
}
afterEach(() => vi.useRealTimers());

describe("Pontualidade inicial presumida sem alterações financeiras", () => {
  it("presume uma parcela integralmente paga sem investigar ou inventar sua data", () => {
    const d = fixture(), before = structuredClone(d);
    const p = payments(d);
    expect(p.presumedInitialOnTime).toBe(1);
    expect(p.paidOnTime).toBe(1);
    expect(p.behavioral?.evaluatedClosed).toBe(2);
    expect(p.punctuality.value).toBe(50);
    expect(p.behavioral?.assessments.map(a => a.obligationId)).toEqual(["next"]);
    expect(d).toEqual(before);
  });
  it("prioriza R$ 60 do dia e depois R$ 40 de pendência inicial, sem contar atraso anterior", () => {
    const d = fixture(); d.events.push(uiReceipt("new", "2026-01-02", 100));
    const p = payments(d);
    expect(p.punctuality.value).toBe(100);
    expect(p.punctuality.status).toBe("completo");
    expect(p.behavioral?.allocations.map(a => [a.obligationId, a.amount])).toEqual([["next", 60], ["prior", 40]]);
    expect(p.overdueOpen).toEqual({ count: 0, amount: 0 });
    expect(financial(d).totalRecebido.value).toBe(120);
  });
  it("parcial posterior não cumpre; recuperação não apaga atraso nem duplica a base", () => {
    const d = fixture(); d.events.push(uiReceipt("part", "2026-01-02", 30), uiReceipt("recover", "2026-01-03", 70));
    const p = payments(d);
    expect(p.partialPayments.value).toBe(1);
    expect(p.paidLate).toBe(1);
    // A pendência anterior quitada depois conta como paga por presunção; a parcial nova continua penalizada.
    expect(p.punctuality.value).toBe(66.67);
    expect(p.behavioral?.evaluatedClosed).toBe(3);
  });
  it("preserva parcial inicial vinculada ao futuro sem criar crédito livre", () => {
    const d = fixture(), s = d.profileZero?.snapshots[0];
    if (!s) throw new Error("Fotografia ausente");
    const next = s.initial_condition.installments.find(i => i.id === "next");
    if (!next) throw new Error("Parcela ausente");
    next.paid_amount = 20; next.status = "partial";
    next.analytical_money = { amount: 60, paid_amount: 20, remaining_amount: 40 };
    d.events.push(uiReceipt("new", "2026-01-02", 40));
    const p = payments(d);
    expect(p.punctuality.value).toBe(100);
    expect(p.behavioral?.allocations).toHaveLength(1);
    expect(p.behavioral?.allocations[0].amount).toBe(40);
    expect(p.behavioral?.assessments[0].anticipated).toBe(20);
  });
  it("antecipação nova cobre pendência inicial antes de futuro", () => {
    const d = fixture(); d.events.push(uiReceipt("advance", "2026-01-01", 100));
    const p = payments(d);
    expect(p.behavioral?.allocations.map(a => [a.obligationId, a.amount])).toEqual([["prior", 40], ["next", 60]]);
    expect(p.punctuality.value).toBe(100);
  });
  it("retroativo novo reduz pendência sem avaliar vencimento anterior", () => {
    const d = fixture(); d.events.push(uiReceipt("retro", "2025-12-30", 40));
    const p = payments(d);
    // O retroativo quita a pendência anterior (como na operação) e ela passa a contar como paga.
    expect(p.behavioral?.allocations).toEqual([]);
    expect(p.behavioral?.evaluatedClosed).toBe(3);
    expect(p.punctuality.value).toBe(66.67);
    const reversed = fixture(); reversed.events.push({ ...uiReceipt("retro", "2025-12-30", 40), reversed_at: "2026-01-03T18:00:00Z" });
    expect(payments(reversed).behavioral?.evaluatedClosed).toBe(2);
  });
  it("estorno posterior preserva corte histórico e invalida recebimento na visão atual", () => {
    const d = fixture(); d.events.push({ ...uiReceipt("new", "2026-01-02", 60), reversed_at: "2026-01-03T18:00:00Z" });
    expect(payments(d).punctuality.value).toBe(50);
    expect(payments(d, undefined, { from: "2026-01-01", to: "2026-01-02" }).punctuality.value).toBe(100);
  });
  it("base presumida entra somente no período da implantação, nunca em datas antigas inventadas", () => {
    const d = fixture();
    expect(payments(d, undefined, { from: "2025-12-01", to: "2025-12-31" }).presumedInitialOnTime).toBe(0);
    const p = payments(d, undefined, { from: "2026-01-02", to: "2026-01-03" });
    expect(p.presumedInitialOnTime).toBe(0);
    expect(p.punctuality.value).toBe(0);
    expect(payments(d, ["other"]).presumedInitialOnTime).toBe(0);
  });
  it("sem parcelas iniciais pagas nem vencimentos encerrados aguarda avaliação", () => {
    const d = fixture(); vi.setSystemTime(new Date("2026-01-02T12:00:00Z"));
    const s = d.profileZero?.snapshots[0];
    if (!s) throw new Error("Fotografia ausente");
    s.initial_condition.installments = s.initial_condition.installments.filter(i => i.id !== "paid");
    expect(behavioralPresentation(payments(d))?.awaiting).toBe(true);
    expect(payments(d).punctuality.value).toBeNull();
  });
  it("novo contrato é avaliado desde o primeiro vencimento, sem presunções", () => {
    const d = fixture();
    d.loans.push({ ...d.loans[0], id: "new", loan_date: "2026-01-02" });
    if (!d.profileZero) throw new Error("Contexto ausente");
    d.profileZero.schedules = { new: { complete: true, installments: [
      { id: "new-first", loan_id: "new", due_date: "2026-01-03", amount: 60, paid_amount: 0, status: "pending" },
    ] } };
    d.events.push({ ...uiReceipt("new-pay", "2026-01-03", 60), loan_id: "new" });
    const p = payments(d, ["new"]);
    expect(p.presumedInitialOnTime).toBe(0);
    expect(p.punctuality.value).toBe(100);
    expect(p.behavioral?.evaluatedClosed).toBe(1);
  });
  it("lacunas financeiras anteriores não bloqueiam recebimentos novos comprovados", () => {
    const d = fixture(), s = d.profileZero?.snapshots[0];
    if (!s) throw new Error("Fotografia ausente");
    s.initial_condition.financial_base = { reconciled: false, cash_evidence: "unknown" };
    s.evidence_notes = ["Divisão inicial desconhecida"];
    d.events.push(uiReceipt("new", "2026-01-02", 60));
    expect(payments(d).punctuality.value).toBe(100);
    expect(payments(d).punctuality.status).toBe("completo");
  });
  it("quitada inicialmente permanece presumida após renovação sem contar absorção", () => {
    const d = fixture(); d.loans[0].status = "renegotiated";
    d.events.push({ ...uiReceipt("renew", "2026-01-02", 0), event_type: "renovacao", metadata: { old_loan_id: loanId, renew_paid_amount: 0 } });
    expect(payments(d).presumedInitialOnTime).toBe(1);
    expect(payments(d).behavioral?.allocations).toEqual([]);
  });
  it("parcela futura já paga entra uma vez na presunção e nunca é simulada de novo", () => {
    const d = fixture(), s = d.profileZero?.snapshots[0];
    if (!s) throw new Error("Fotografia ausente");
    const next = s.initial_condition.installments.find(i => i.id === "next");
    if (!next) throw new Error("Parcela ausente");
    next.status = "paid"; next.paid_amount = 60;
    next.analytical_money = { amount: 60, paid_amount: 60, remaining_amount: 0 };
    const p = payments(d);
    expect(p.presumedInitialOnTime).toBe(2);
    expect(p.behavioral?.evaluatedClosed).toBe(2);
    expect(p.behavioral?.assessments).toEqual([]);
    expect(p.punctuality.value).toBe(100);
  });
  it("estorno comprovado de pagamento inicial remove a presunção e mantém a pendência sem penalização antiga", () => {
    const d = fixture(), s = d.profileZero?.snapshots[0];
    if (!s || !d.profileZero) throw new Error("Fotografia ausente");
    const original = { ...uiReceipt("old-paid", "2025-12-20", 60), metadata: {
      affected_installments: [{ installment_id: "paid", amount_applied: 60, status_after: "paid" }],
    } };
    s.initial_condition.payment_evidence.push(original);
    d.profileZero.activation.source_frontier.event_states.push({ id: original.id });
    d.events.push({ ...original, reversed_at: "2026-01-03T12:00:00Z" });
    expect(payments(d).presumedInitialOnTime).toBe(0);
    expect(payments(d).behavioral?.evaluatedClosed).toBe(1);
    expect(payments(d, undefined, { from: "2026-01-01", to: "2026-01-02" }).presumedInitialOnTime).toBe(1);
  });
  it.each(["brasil", "max", "future"])("a mesma lógica é automática para a empresa %s", admin => {
    const d = fixture();
    if (!d.profileZero) throw new Error("Contexto ausente");
    d.profileZero.activation.admin_id = admin;
    d.profileZero.snapshots.forEach(s => { s.admin_id = admin; });
    d.loans.forEach(l => { l.admin_id = admin; });
    d.events = d.events.map(e => ({ ...e, admin_id: admin }));
    expect(payments(d).presumedInitialOnTime).toBe(1);
    expect(payments(d).punctuality.value).toBe(50);
  });
});