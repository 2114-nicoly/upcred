import { describe, expect, it } from "vitest";
import { computeBehavioralPunctuality as compute, type BehavioralInput, type BehavioralEvent } from "@/lib/client-behavioral-punctuality";

const obligation = (id: string, dueDate: string, amount = 100, contractId = "l") => ({
  id, contractId, dueDate, amount, dateEvidence: "original" as const, amountProven: true,
});
const payment = (id: string, cash_date: string, amount_in: number, extra: Partial<BehavioralEvent> = {}): BehavioralEvent => ({
  id, cash_date, amount_in, client_id: "c", loan_id: "l", event_type: "pagamento", ...extra,
});
type MutableInput = Omit<BehavioralInput, "contracts" | "obligations" | "events"> & {
  contracts: BehavioralInput["contracts"][number][];
  obligations: BehavioralInput["obligations"][number][];
  events: BehavioralEvent[];
};
const fixture = (extra: Partial<MutableInput> = {}): MutableInput => ({
  clientId: "c", today: "2026-12-09",
  contracts: [{ id: "l", clientId: "c", cycleId: "one", startsOn: "2026-12-01", receiptsComplete: true, scheduleComplete: true }],
  obligations: [obligation("a", "2026-12-04"), obligation("b", "2026-12-05"), obligation("c", "2026-12-07")],
  events: [], ...extra,
});

describe("pontualidade comportamental isolada e somente de leitura", () => {
  it("prioriza a obrigação do dia sem contaminar os seguintes com atraso antigo", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-05", 100), payment("f", "2026-12-07", 100)] }));
    expect(r.punctuality).toBe(66.67);
    expect(r.onTime).toBe(2);
    expect(r.missedAtDue).toBe(1);
    expect(r.assessments.map(a => a.state)).toEqual(["nao_cumprida", "cumprida_no_prazo", "cumprida_no_prazo"]);
    expect(r.allocations.map(a => a.obligationId)).toEqual(["b", "c"]);
  });
  it("parcial identifica R$60 faltantes mesmo após recuperação posterior", () => {
    const r = compute(fixture({ events: [payment("a", "2026-12-04", 100), payment("b", "2026-12-05", 40), payment("c", "2026-12-07", 160)] }));
    expect(r.assessments[1]).toMatchObject({ state: "parcial_no_vencimento", coveredAtDue: 40, missingAtDue: 60,
      recoveredLater: 60, remainingSimulated: 0, recoveredOn: "2026-12-07" });
    expect(r.partialAtDue).toBe(1);
    expect(r.punctuality).toBe(66.67);
  });
  it("ausência sem antecipação não cumpre nenhum vencimento", () => {
    const r = compute(fixture());
    expect(r.missedAtDue).toBe(3);
    expect(r.punctuality).toBe(0);
    expect(r.confidence).toBe("completo");
    expect(r.assessments[0].missingAtDue).toBe(100);
  });
  it("excedente recupera mais antigas antes de antecipar e não duplica dinheiro", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-05", 250)] }));
    expect(r.allocations).toEqual([
      { eventId: "e", obligationId: "b", date: "2026-12-05", amount: 100 },
      { eventId: "e", obligationId: "a", date: "2026-12-05", amount: 100 },
      { eventId: "e", obligationId: "c", date: "2026-12-05", amount: 50 },
    ]);
    expect(r.assessments[0]).toMatchObject({ state: "nao_cumprida", missingAtDue: 100, recoveredLater: 100 });
    expect(r.assessments[2]).toMatchObject({ state: "parcial_no_vencimento", anticipated: 50, missingAtDue: 50 });
    expect(r.allocations.reduce((sum, a) => sum + a.amount, 0)).toBe(250);
  });
  it("antecipação integral cumpre sem pagamento na data e não cria domingo", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-03", 300)] }));
    expect(r.punctuality).toBe(100);
    expect(r.assessments).toHaveLength(3);
    expect(r.assessments[2]).toMatchObject({ anticipated: 100, coveredAtDue: 100 });
    expect(r.assessments.some(a => a.dueDate === "2026-12-06")).toBe(false);
  });
  it("depois do último vencimento recupera atrasos por ordem sem apagar impontualidade", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-08", 150)] }));
    expect(r.allocations.map(a => [a.obligationId, a.amount])).toEqual([["a", 100], ["b", 50]]);
    expect(r.punctuality).toBe(0);
    expect(r.assessments[0].recoveredOn).toBe("2026-12-08");
  });
  it("R$0,01 faltante não arredonda a obrigação para cumprida", () => {
    const r = compute(fixture({ obligations: [obligation("a", "2026-12-04", 100.01)], events: [payment("e", "2026-12-04", 100)] }));
    expect(r.assessments[0].missingAtDue).toBe(0.01);
    expect(r.punctuality).toBe(0);
    expect(r.partialAtDue).toBe(1);
  });
  it("hoje aberto e vencimentos futuros nunca entram no denominador", () => {
    const r = compute(fixture({ today: "2026-12-05", asOf: "2026-12-31" }));
    expect(r.evaluatedClosed).toBe(1);
    expect(r.assessments.map(a => a.state)).toEqual(["nao_cumprida", "nao_encerrada"]);
  });
  it("sem vencimentos encerrados não inventa percentual", () => {
    const r = compute(fixture({ today: "2026-12-04" }));
    expect(r.evaluatedClosed).toBe(0);
    expect(r.punctuality).toBeNull();
    expect(r.confidence).toBe("indisponivel");
  });
  it("corte de período mantém antecipação anterior à data inicial", () => {
    const r = compute(fixture({ fromDate: "2026-12-07", asOf: "2026-12-07", events: [payment("e", "2026-12-03", 300)] }));
    expect(r.assessments).toHaveLength(1);
    expect(r.evaluatedClosed).toBe(1);
    expect(r.punctuality).toBe(100);
    expect(r.assessments[0].anticipated).toBe(100);
  });
  it.each(["2026-12-03T12:00:00Z", "2026-12-05T12:00:00Z", "2026-12-07T23:59:00Z"])("estorno antes/durante/até o final invalida dinheiro: %s", reversed_at => {
    const r = compute(fixture({ asOf: "2026-12-07", events: [payment("e", "2026-12-04", 300, { reversed_at })] }));
    expect(r.punctuality).toBe(0);
    expect(r.allocations).toHaveLength(0);
  });
  it("estorno posterior preserva histórico e é excluído na situação atual", () => {
    const input = fixture({ events: [payment("e", "2026-12-04", 300, { reversed_at: "2026-12-08T12:00:00Z" })] });
    expect(compute({ ...input, asOf: "2026-12-07" }).punctuality).toBe(100);
    expect(compute(input).punctuality).toBe(0);
  });
  it("reprocessa pagamentos posteriores após estorno sem contar recibo invalidado", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-04", 300, { reversed_at: "2026-12-06T12:00:00Z" }), payment("f", "2026-12-07", 100)] }));
    expect(r.onTime).toBe(1);
    expect(r.allocations.map(a => a.eventId)).toEqual(["f"]);
  });
  it("multa e absorção não cobrem obrigação, mesmo na mesma operação", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-04", 50, { metadata: { operation_id: "op" } }),
      payment("m", "2026-12-04", 50, { event_type: "recebimento_multa", metadata: { operation_id: "op", regular_amount: 50 } }),
      payment("a", "2026-12-04", 250, { event_type: "renovacao_absorvida" })] }));
    expect(r.assessments[0].coveredAtDue).toBe(50);
    expect(r.allocations.reduce((s, a) => s + a.amount, 0)).toBe(50);
  });
  it("renovação considera só R$40 em dinheiro, não R$300 absorvidos ou evento auxiliar", () => {
    const input = fixture({ events: [payment("p", "2026-12-05", 340, { origin: "renovacao", metadata: { renewal_event_id: "r" } }),
      payment("r", "2026-12-05", 0, { event_type: "renovacao", metadata: { renew_paid_amount: 40, renew_absorbed_amount: 300 } })] });
    input.contracts[0].ended = { date: "2026-12-05", reason: "renovacao" };
    const r = compute(input);
    expect(r.assessments).toHaveLength(2);
    expect(r.assessments[1].coveredAtDue).toBe(40);
    expect(r.assessments[0].state).toBe("nao_cumprida");
    expect(r.allocations.reduce((s, a) => s + a.amount, 0)).toBe(40);
  });
  it("renegociação com dinheiro separado não trata desconto ou transferência como pagamento", () => {
    const input = fixture({ events: [payment("p", "2026-12-05", 300, { origin: "renegociacao",
      metadata: { client_paid_amount: 10, absorbed_from_new: 250, discount: 40 } })] });
    input.contracts[0].ended = { date: "2026-12-05", reason: "renegociacao" };
    const r = compute(input);
    expect(r.assessments[1].coveredAtDue).toBe(10);
    expect(r.allocations.reduce((s, a) => s + a.amount, 0)).toBe(10);
  });
  it("encerramento estornado não remove vencimentos e histórico anterior ao encerramento preserva calendário", () => {
    const input = fixture();
    input.contracts[0].ended = { date: "2026-12-05", reason: "renovacao", reversed_at: "2026-12-08T12:00:00Z" };
    expect(compute(input).assessments).toHaveLength(3);
    expect(compute({ ...input, asOf: "2026-12-07" }).assessments).toHaveLength(2);
    expect(compute({ ...input, asOf: "2026-12-04" }).assessments).toHaveLength(1);
  });
  it.each(["receiptsComplete", "scheduleComplete"] as const)("sem prova de %s, ausência de evento não significa ausência de pagamento", key => {
    const input = fixture(); input.contracts[0][key] = false;
    const r = compute(input);
    expect(r.punctuality).toBeNull();
    expect(r.unknownClosed).toBe(3);
    expect(r.missedAtDue).toBe(0);
  });
  it.each(["importado", "desconto", "vencimento", "valor"])("bloqueia contrato com base insuficiente: %s", kind => {
    const input = fixture();
    if (kind === "importado") input.contracts[0].undatedPrepaid = 200;
    if (kind === "desconto") input.contracts[0].unresolvedDiscounts = true;
    if (kind === "vencimento") input.obligations[0].dateEvidence = "unproven";
    if (kind === "valor") input.obligations[0].amountProven = false;
    expect(compute(input).confidence).toBe("indisponivel");
    expect(compute(input).evaluatedClosed).toBe(0);
  });
  it("renovação antiga sem divisão segura não inventa dinheiro recebido", () => {
    const r = compute(fixture({ events: [payment("p", "2026-12-04", 300, { origin: "renovacao" })] }));
    expect(r.confidence).toBe("indisponivel");
    expect(r.allocations).toHaveLength(0);
  });
  it("dinheiro auxiliar da renovação no sucessor sem pagamento pareado é lacuna", () => {
    const r = compute(fixture({ events: [payment("r", "2026-12-05", 0, { loan_id: "successor", event_type: "renovacao",
      metadata: { old_loan_id: "l", renew_paid_amount: 40 } })] }));
    expect(r.confidence).toBe("indisponivel");
    expect(r.missedAtDue).toBe(0);
  });
  it("renovação pareada no sucessor conta apenas o dinheiro do contrato anterior", () => {
    const r = compute(fixture({ events: [payment("p", "2026-12-05", 340, { origin: "renovacao", metadata: { renewal_event_id: "r" } }),
      payment("r", "2026-12-05", 0, { loan_id: "successor", event_type: "renovacao", metadata: { old_loan_id: "l", renew_paid_amount: 40 } })] }));
    expect(r.assessments[1].coveredAtDue).toBe(40);
    expect(r.confidence).toBe("completo");
  });
  it("dois atrasos são recuperados da data mais antiga à mais recente", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-07", 250)] }));
    expect(r.allocations.map(a => [a.obligationId, a.amount])).toEqual([["c", 100], ["a", 100], ["b", 50]]);
  });
  it("vencimento confirmado por auditoria é aceito sem usar datas financeiras de parcelas", () => {
    const input = fixture({ events: [payment("e", "2026-12-04", 100)] });
    input.obligations[0].dateEvidence = "audit";
    expect(compute(input).onTime).toBe(1);
  });
  it("antecipação parcial mais pagamento do dia completa exatamente a obrigação", () => {
    const r = compute(fixture({ events: [payment("e", "2026-12-03", 40), payment("f", "2026-12-04", 60)] }));
    expect(r.assessments[0]).toMatchObject({ state: "cumprida_no_prazo", anticipated: 40, coveredAtDue: 100, missingAtDue: 0 });
  });
  it("confiança parcial usa apenas denominador avaliável de contratos independentes", () => {
    const input = fixture({ events: [payment("e", "2026-12-03", 300)] });
    input.contracts.push({ ...input.contracts[0], id: "legacy", receiptsComplete: false });
    input.obligations.push(obligation("d", "2026-12-04", 100, "legacy"));
    const r = compute(input);
    expect(r.confidence).toBe("parcial");
    expect(r.punctuality).toBe(100);
    expect(r.evaluatedClosed).toBe(3);
    expect(r.unknownClosed).toBe(1);
  });
  it("isola cliente e ciclo sem transferir excedente para contrato sucessor", () => {
    const input = fixture({ events: [payment("e", "2026-12-03", 300), payment("foreign", "2026-12-04", 300, { client_id: "other" })] });
    input.contracts.push({ ...input.contracts[0], id: "new", cycleId: "two" });
    input.obligations.push(obligation("new-a", "2026-12-04", 100, "new"));
    expect(compute({ ...input, cycleId: "two" }).punctuality).toBe(0);
    expect(compute({ ...input, cycleId: "one" }).onTime).toBe(3);
  });
  it("pagamento duplicado idêntico conta uma vez e operação conflitante fica indisponível", () => {
    const e = payment("e", "2026-12-04", 100, { metadata: { operation_id: "op" } });
    expect(compute(fixture({ events: [e, { ...e }] })).onTime).toBe(1);
    const r = compute(fixture({ events: [e, { ...e, id: "other" }] }));
    expect(r.punctuality).toBeNull();
    expect(r.allocations).toHaveLength(0);
  });
  it.each(["2026-02-30", "inválida"])("datas impossíveis bloqueiam resultados: %s", asOf => {
    expect(compute(fixture({ asOf })).punctuality).toBeNull();
    expect(compute(fixture({ asOf })).assessments).toHaveLength(0);
  });
  it("valor inválido ou pagamento sem vínculo torna a avaliação indisponível", () => {
    expect(compute(fixture({ events: [payment("e", "2026-12-04", 1.001)] })).confidence).toBe("indisponivel");
    expect(compute(fixture({ events: [payment("e", "2026-12-04", 100, { loan_id: null })] })).confidence).toBe("indisponivel");
  });
  it("não altera nenhuma entrada, nem usa a distribuição financeira fornecida", () => {
    const input = fixture({ events: [payment("e", "2026-12-05", 100, { metadata: {
      affected_installments: [{ installment_id: "a", amount_applied: 100 }], remaining_balance_after: 200,
    } })] });
    const before = JSON.stringify(input);
    function freeze(value: unknown): void {
      if (value && typeof value === "object") { Object.freeze(value); Object.values(value).forEach(freeze); }
    }
    freeze(input);
    expect(compute(input).allocations[0].obligationId).toBe("b");
    expect(JSON.stringify(input)).toBe(before);
  });
});
describe("reconhecimento imediato e penalidade só após o vencimento", () => {
  it("conta na hora a parcela de hoje paga e a antecipada; a de hoje sem pagamento não penaliza", () => {
    const base = { obligations: [obligation("t", "2026-12-09"), obligation("f", "2026-12-10")] };
    const paid = compute(fixture({ ...base, events: [payment("e", "2026-12-09", 200)] }));
    expect(paid.onTime).toBe(2);
    expect(paid.evaluatedClosed).toBe(2);
    const unpaid = compute(fixture(base));
    expect(unpaid.evaluatedClosed).toBe(0);
    expect(unpaid.missedAtDue).toBe(0);
  });
});
