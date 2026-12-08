/**
 * Perfil Financeiro — aba Pagamentos (pontualidade). SOMENTE LEITURA.
 *
 * Regras:
 * - Parcelas elegíveis: regulares (is_penalty = false) de contratos não
 *   cancelados, exceto status cancelled/renegotiated e parcelas substituídas
 *   por renovação (quitadas por absorção de saldo, sem dinheiro).
 * - Paga integralmente = status "paid". Parciais nunca contam como pagas.
 * - Data de quitação = resolveInstallmentPaidDate (cash_date do evento não
 *   estornado que a deixou paga). Fallback paid_at só em contratos sem
 *   sucessor e não importados; caso contrário a data é desconhecida e a
 *   parcela sai da pontualidade (indicador fica parcial).
 * - Estornos: eventos estornados são ignorados e o estado atual da parcela
 *   já reflete o estorno.
 * - Dias de atraso seguem o calendário existente: contratos diários não
 *   contam domingos.
 * - Pontualidade = no prazo ÷ (no prazo + com atraso + vencidas em aberto).
 */
import { fetchClientProfileData, type ClientProfileData } from "@/lib/client-profile-data";
import { profileEventsAt, profileToday } from "@/lib/profile-event-time";
import { resolveInstallmentPaidDate } from "@/lib/installment-paid-date";
import type { IndicatorStatus } from "@/lib/client-financial-profile";
import { computeBehavioralPunctuality, type BehavioralObligation, type BehavioralPunctuality } from "./client-behavioral-punctuality";
import { prepareProfileZero, validZeroDay, zeroCash, zeroCents, zeroDay, zeroValidEvents } from "./client-profile-zero";

export interface PayLoan {
  id: string; client_id: string; status: string; payment_type: string; created_at: string;
  renewed_from_loan_id?: string | null; is_imported_ongoing?: boolean | null;
}
export interface PayInstallment {
  id: string; loan_id: string; amount: unknown; paid_amount: unknown; due_date: string;
  status: string; is_penalty: boolean; paid_at?: string | null;
}
export interface PayEvent {
  id: string; event_type: string; origin?: string | null; loan_id?: string | null;
  cash_date: string; created_at?: string | null; reversed_at?: string | null;
  metadata?: Record<string, any> | null;
}
export interface PaymentProfile {
  dueUntilToday: number;
  paidOnTime: number;
  paidLate: number;
  punctuality: { value: number | null; status: IndicatorStatus; notes: string[] };
  avgLateDays: { value: number | null; status: IndicatorStatus };
  partialPayments: { value: number; status: IndicatorStatus };
  overdueOpen: { count: number; amount: number };
  unknownPaidDate: number;
  /** Parcelas cuja situação na data final não pôde ser reconstruída (fora das contagens). */
  historicalUnknown?: number;
  status: IndicatorStatus;
  notes: string[];
  behavioral?: BehavioralPunctuality;
  /** Frozen fully paid installments; presumption only, never an assigned payment date. */
  presumedInitialOnTime?: number;
}

const cents = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };

/** Dias de atraso entre vencimento e pagamento; diários ignoram domingos. */
export function lateDaysBetween(due: string, paid: string, paymentType: string): number {
  const d = new Date(due.slice(0, 10) + "T12:00:00");
  const p = new Date(paid.slice(0, 10) + "T12:00:00");
  let days = 0;
  const cur = new Date(d);
  cur.setDate(cur.getDate() + 1);
  while (cur <= p) {
    if (!(paymentType === "daily" && cur.getDay() === 0)) days++;
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

export function computePaymentProfile(input: {
  clientId: string; today: string; fromDate?: string; loans: PayLoan[]; installments: PayInstallment[]; events: PayEvent[];
}): PaymentProfile {
  const loans = new Map(input.loans.filter((l) => l.client_id === input.clientId && l.status !== "cancelled").map((l) => [l.id, l]));
  const hasSuccessor = new Set(input.loans.map((l) => l.renewed_from_loan_id).filter(Boolean) as string[]);
  for (const l of input.loans) if (l.status === "renegotiated") hasSuccessor.add(l.id);
  const events = input.events.filter((e) => !e.reversed_at && e.event_type === "pagamento" && e.loan_id && loans.has(e.loan_id));
  const byLoan = new Map<string, PayEvent[]>();
  for (const e of events) byLoan.set(e.loan_id!, [...(byLoan.get(e.loan_id!) ?? []), e]);

  const notes = new Set<string>();
  let due = 0, onTime = 0, late = 0, lateSum = 0, unknown = 0, openCount = 0, openCents = 0;
  const seen = new Set<string>();
  for (const i of input.installments) {
    if (seen.has(i.id)) continue; seen.add(i.id);
    const loan = loans.get(i.loan_id);
    if (!loan || i.is_penalty || i.status === "cancelled" || i.status === "renegotiated") continue;
    const dueDate = i.due_date.slice(0, 10);
    if (dueDate > input.today) continue;
    if (input.fromDate && dueDate < input.fromDate) continue;

    if (i.status === "paid") {
      const evs = byLoan.get(i.loan_id) ?? [];
      const payer = evs.filter((e) => (e.metadata?.affected_installments ?? []).some(
        (a: any) => a?.installment_id === i.id && a.status_after === "paid" && Number(a.amount_applied ?? 0) > 0));
      const last = payer.sort((a, b) => a.cash_date.localeCompare(b.cash_date)).at(-1);
      // Quitada por absorção na renovação: substituída, não é pagamento.
      if (last && last.origin === "renovacao" && Number(last.metadata?.absorbed_by_renewal ?? 1) > 0.004) continue;
      if (!last && hasSuccessor.has(loan.id)) continue;
      due++;
      const allowFallback = !hasSuccessor.has(loan.id) && !loan.is_imported_ongoing;
      const paidDate = last ? last.cash_date : allowFallback ? resolveInstallmentPaidDate(i, []) : null;
      if (!paidDate) {
        unknown++;
        notes.add(loan.is_imported_ongoing
          ? "Parcelas pagas antes da importação não têm data de pagamento."
          : "Algumas parcelas pagas não têm data de pagamento registrada.");
        continue;
      }
      const days = lateDaysBetween(dueDate, paidDate, loan.payment_type);
      if (days > 0) { late++; lateSum += days; } else onTime++;
    } else {
      due++;
      if (dueDate < input.today) {
        const rest = cents(i.amount) - cents(i.paid_amount);
        if (rest > 0) { openCount++; openCents += rest; }
      }
    }
  }

  let partial = 0, legacy = 0;
  for (const e of events) {
    const aff = e.metadata?.affected_installments;
    if (!Array.isArray(aff)) { legacy++; continue; }
    if (aff.some((a: any) => Number(a?.amount_applied ?? 0) > 0 && a.status_after !== "paid")) partial++;
  }
  if (legacy) notes.add("Pagamentos antigos sem detalhe por parcela não entram na contagem de parciais.");

  const denom = onTime + late + openCount;
  const st: IndicatorStatus = denom === 0 ? "indisponivel" : unknown > 0 ? "parcial" : "completo";
  return {
    dueUntilToday: due,
    paidOnTime: onTime,
    paidLate: late,
    punctuality: { value: denom ? Math.round((onTime / denom) * 10000) / 100 : null, status: st, notes: [...notes] },
    avgLateDays: { value: late ? Math.round((lateSum / late) * 10) / 10 : null, status: late ? (unknown ? "parcial" : "completo") : "indisponivel" },
    partialPayments: { value: partial, status: legacy ? "parcial" : "completo" },
    overdueOpen: { count: openCount, amount: openCents / 100 },
    unknownPaidDate: unknown,
    status: st,
    notes: [...notes],
  };
}

/**
 * Reconstrói o estado na data `asOf`: eventos registrados até ela e ainda
 * válidos nela (estornos posteriores não contam), parcelas pagas somente se
 * um desses eventos as deixou pagas, e renovações/renegociações posteriores
 * desfeitas. Parcelas sem detalhe e com data de pagamento desconhecida ficam
 * como estão (sinalizadas).
 */
export function stateAsOf(input: { loans: PayLoan[]; installments: PayInstallment[]; events: PayEvent[] }, asOf: string, loanDates: Map<string, string>) {
  const day = (d?: string | null) => (d ?? "").slice(0, 10);
  const events = profileEventsAt(input.events, asOf);
  const loans = input.loans.filter((l) => (loanDates.get(l.id) ?? day(l.created_at)) <= asOf);
  const kept = new Set(loans.map((l) => l.id));
  const succ = new Set(loans.map((l) => l.renewed_from_loan_id).filter(Boolean) as string[]);
  const loansAt = loans.map((l) => (l.status === "renegotiated" && !succ.has(l.id) ? { ...l, status: "open" } : l));
  const applied = new Map<string, number>(), paidBy = new Set<string>();
  for (const e of events) for (const a of (e.metadata?.affected_installments ?? []) as any[]) {
    if (!a?.installment_id) continue;
    applied.set(a.installment_id, (applied.get(a.installment_id) ?? 0) + Number(a.amount_applied ?? 0));
    if (a.status_after === "paid" && Number(a.amount_applied ?? 0) > 0) paidBy.add(a.installment_id);
  }
  const detailed = new Set(input.events.flatMap((e) => ((e.metadata?.affected_installments ?? []) as any[]).map((a) => a?.installment_id)));
  const loanOf = new Map(loansAt.map((l) => [l.id, l]));
  const unknown = new Set<string>();
  const installments = input.installments.filter((i) => kept.has(i.loan_id)).map((i): PayInstallment | null => {
    const loan = loanOf.get(i.loan_id)!;
    const reopened = i.status === "renegotiated" && loan.status !== "renegotiated";
    if (i.status === "cancelled" || (i.status === "renegotiated" && !reopened)) return i;
    if (!detailed.has(i.id)) {
      // Sem detalhe por parcela: só paid_at decide; sem data, a situação histórica é indisponível.
      if (i.status === "paid") {
        if (!i.paid_at) { unknown.add(i.id); return null; }
        return day(i.paid_at) > asOf ? { ...i, status: "pending", paid_amount: 0 } : i;
      }
      if (cents(i.paid_amount) > 0) { unknown.add(i.id); return null; }
      return reopened ? { ...i, status: "pending" } : i;
    }
    if (paidBy.has(i.id)) return { ...i, status: "paid" };
    const paid = applied.get(i.id) ?? 0;
    return { ...i, status: paid > 0 ? "partial" : "pending", paid_amount: paid };
  });
  // Só conta as que vencem até a data; as demais não aparecem no período.
  const historicalUnknown = input.installments.filter((i) => unknown.has(i.id) && i.due_date.slice(0, 10) <= asOf).length;
  return { loans: loansAt, installments: installments.filter(Boolean) as PayInstallment[], events, historicalUnknown };
}

export function buildClientPaymentProfile(data: ClientProfileData, loanIds?: string[], period?: { from: string; to: string }): PaymentProfile {
  if (data.profileZero) return buildZeroPaymentProfile(data, loanIds, period);
  const { clientId } = data;
  const allLoans = data.loans as PayLoan[];
  const loans = loanIds ? allLoans.filter((l) => loanIds.includes(l.id)) : allLoans;
  const scoped = new Set(loans.map((l) => l.id));
  const installments = (data.installments as PayInstallment[]).filter((i) => scoped.has(i.loan_id));
  const events = (data.events as PayEvent[]).filter((e) => e.event_type === "pagamento");
  const today = profileToday();
  if (period && period.to < today) {
    // Período passado: situação das parcelas na data final.
    const loanDates = new Map((data.loans as any[]).map((d) => [d.id, (d.loan_date ?? d.created_at).slice(0, 10)]));
    const { historicalUnknown, ...at } = stateAsOf({ loans, installments, events }, period.to, loanDates);
    const unknownInPeriod = installments.filter((i) => i.due_date.slice(0, 10) >= period.from && i.due_date.slice(0, 10) <= period.to
      && !at.installments.some((x) => x.id === i.id) && at.loans.some((l) => l.id === i.loan_id) && !i.is_penalty).length;
    const r = computePaymentProfile({ clientId, ...at, today: period.to, fromDate: period.from });
    if (!unknownInPeriod) return r;
    const note = `${unknownInPeriod} parcela(s) sem situação histórica disponível ficaram fora das contagens.`;
    const st = (s: IndicatorStatus): IndicatorStatus => (s === "completo" ? "parcial" : s);
    return { ...r, historicalUnknown: unknownInPeriod, status: st(r.status), notes: [note, ...r.notes],
      punctuality: { ...r.punctuality, status: st(r.punctuality.status), notes: [note, ...r.punctuality.notes] } };
  }
  return computePaymentProfile({ clientId, loans, installments, events, today, fromDate: period?.from });
}

function buildZeroPaymentProfile(data: ClientProfileData, loanIds?: string[], period?: { from: string; to: string }): PaymentProfile {
  const z = prepareProfileZero(data, loanIds), today = profileToday();
  const obligations: BehavioralObligation[] = [];
  let presumedInitialOnTime = 0;
  const includeInitial = (!period || period.from <= z.activation.financial_date)
    && (!period || period.to >= z.activation.financial_date);
  const contracts = z.loans.map(l => {
    const frozen = z.initial.get(l.id);
    const schedule = frozen ? { complete: frozen.initial_condition.calendar_basis === "current_at_activation",
      installments: frozen.initial_condition.installments } : data.profileZero?.schedules?.[l.id];
    const historicalEnd = period?.to && period.to < today ? period.to : undefined;
    const initialReversals = frozen?.initial_condition.payment_evidence.filter(e => e.event_type === "pagamento" && !e.reversed_at
      && data.events.some(current => current.id === e.id && current.reversed_at && (!historicalEnd || zeroDay(current.reversed_at) <= historicalEnd))) ?? [];
    const unprovenReversal = initialReversals.some(e => !Array.isArray(e.metadata?.affected_installments)
      || e.metadata.affected_installments.some((a: any) => zeroCents(a.amount_applied) === null)
      || e.metadata.affected_installments.reduce((sum: number, a: any) => sum + (zeroCents(a.amount_applied) ?? 0), 0) !== zeroCash(e, frozen?.initial_condition.payment_evidence ?? []));
    for (const i of schedule?.installments ?? []) {
      if (i.is_penalty || i.status === "cancelled" || i.status === "renegotiated") continue;
      // The activation day itself stays open for normal evaluation; only earlier dues are protected.
      const old = !!frozen && zeroDay(i.reference_due_date ?? i.due_date) < z.activation.financial_date;
      const money = i.analytical_money;
      const paid = zeroCents(money?.paid_amount ?? i.paid_amount ?? 0);
      const amount = zeroCents(money?.amount ?? i.amount);
      const reversedPaid = initialReversals.reduce((sum, e) => sum + (Array.isArray(e.metadata?.affected_installments) ? e.metadata.affected_installments : []).filter((a: any) => a.installment_id === i.id)
        .reduce((subtotal: number, a: any) => subtotal + (zeroCents(a.amount_applied) ?? 0), 0), 0);
      // A paid snapshot is presumed punctual, without replaying dates or allocating its cash again.
      if (frozen && i.status === "paid" && amount !== null && amount > 0 && !unprovenReversal && reversedPaid === 0) {
        if (includeInitial) presumedInitialOnTime++;
        continue;
      }
      // Frozen partial amounts are tied to this obligation, not fungible advance credits.
      const remaining = zeroCents(money?.remaining_amount)
        ?? (amount !== null && paid !== null && paid <= amount ? amount - paid : null);
      obligations.push({ id: i.id, contractId: l.id, dueDate: zeroDay(i.reference_due_date ?? i.due_date),
        amount: frozen && old ? remaining === null ? null : (remaining + reversedPaid) / 100 : amount === null ? null : amount / 100,
        initialCovered: frozen && !old && paid !== null ? Math.max(0, paid - reversedPaid) / 100 : 0,
        excludeFromEvaluation: old, dateEvidence: schedule?.complete ? "audit" : "unproven",
        amountProven: !!schedule?.complete && !unprovenReversal && reversedPaid <= (paid ?? 0)
          && (old ? remaining !== null : amount !== null && paid !== null && paid <= amount) });
    }
    const ending = z.events.find(e => (e.event_type === "renovacao" || e.event_type === "renegociacao") && e.metadata?.old_loan_id === l.id)
      ?? z.renegotiations.find(r => r.original_loan_id === l.id);
    const endDate = ending ? zeroDay(ending.cash_date ?? ending.created_at) : null;
    const hasUnresolvedEnd = (l.status === "renegotiated" || l.status === "cancelled") && !endDate;
    return { id: l.id, clientId: data.clientId, startsOn: frozen ? z.activation.financial_date : zeroDay(l.loan_date ?? l.created_at),
      receiptsComplete: !z.blocked.has(l.id) && !z.blocked.has("*"), scheduleComplete: !!schedule?.complete,
      unresolvedDiscounts: hasUnresolvedEnd || z.events.some(e => e.loan_id === l.id && Number(e.metadata?.discount_amount ?? e.metadata?.discount ?? 0) > 0),
      ...(endDate ? { ended: { date: endDate, reason: (ending?.event_type === "renovacao" ? "renovacao" : "renegociacao") as "renovacao" | "renegociacao", reversed_at: ending?.reversed_at } } : {}) };
  });
  // Post-zero identities dated before the zero (retroactive) are applied on the zero day for frozen contracts:
  // they reduce initial pendencies/coverage, while pre-zero obligations stay excluded from evaluation.
  // Retroactive receipts first settle the protected pre-zero pendencies (oldest first), as the
  // operational payment did; the excess keeps flowing to the simulator on the zero day.
  const historicalCut = period?.to && period.to < today ? period.to : undefined;
  const oldBalance = new Map(obligations.filter(o => o.excludeFromEvaluation && o.amount !== null)
    .map(o => [o.id, { o, left: zeroCents(o.amount) ?? 0, last: null as string | null }]));
  const retroLeft = new Map<string, number>();
  for (const e of zeroValidEvents(z.events, historicalCut).filter(e => e.event_type === "pagamento" && z.initial.has(e.loan_id)
    && validZeroDay(zeroDay(e.cash_date)) && zeroDay(e.cash_date) < z.activation.financial_date
    && (!historicalCut || zeroDay(e.cash_date) <= historicalCut)).sort((a, b) => zeroDay(a.cash_date).localeCompare(zeroDay(b.cash_date)) || a.id.localeCompare(b.id))) {
    let rest = zeroCash(e, z.events);
    if (rest === null) continue;
    for (const x of [...oldBalance.values()].filter(x => x.o.contractId === e.loan_id).sort((a, b) => a.o.dueDate.localeCompare(b.o.dueDate) || a.o.id.localeCompare(b.o.id))) {
      const applied = Math.min(rest, x.left);
      if (applied <= 0) continue;
      x.left -= applied; rest -= applied; x.last = zeroDay(e.cash_date);
    }
    retroLeft.set(e.id, rest);
  }
  const events = z.events.map(e => z.initial.has(e.loan_id) && validZeroDay(zeroDay(e.cash_date)) && zeroDay(e.cash_date) < z.activation.financial_date
    ? { ...e, cash_date: z.activation.financial_date } : e).map(e => {
    if (e.event_type !== "pagamento") return e;
    const raw = zeroCash(e, z.events), c = retroLeft.has(e.id) ? retroLeft.get(e.id)! : raw, amount = c === null ? null : c / 100;
    return { ...e, amount_in: amount, metadata: { ...e.metadata,
      ...(e.origin === "renovacao" ? { renew_paid_amount: amount } : {}),
      ...(e.origin === "renegociacao" ? { client_paid_amount: amount } : {}) } };
  });
  const b = computeBehavioralPunctuality({ clientId: data.clientId, today, asOf: period?.to, fromDate: period?.from,
    contracts, obligations: obligations.map(o => oldBalance.has(o.id) ? { ...o, amount: oldBalance.get(o.id)!.left / 100 } : o), events });
  // Pre-zero pendencies later settled in full count as paid and punctual by presumption (never penalized).
  let settledInitial = 0;
  for (const x of oldBalance.values()) {
    const parts = b.allocations.filter(a => a.obligationId === x.o.id);
    const left = x.left - parts.reduce((s, a) => s + (zeroCents(a.amount) ?? 0), 0);
    const last = parts.at(-1)?.date ?? x.last;
    if ((zeroCents(x.o.amount) ?? 0) > 0 && left <= 0 && last && (!period || (last >= period.from && last <= period.to))) settledInitial++;
  }
  b.evaluatedClosed += presumedInitialOnTime + settledInitial;
  b.onTime += presumedInitialOnTime + settledInitial;
  b.punctuality = b.evaluatedClosed ? Math.round(b.onTime * 10000 / b.evaluatedClosed) / 100 : null;
  b.confidence = b.evaluatedClosed === 0 ? "indisponivel" : b.unknownClosed || b.coverageUnknown ? "parcial" : "completo";
  const evaluated = b.assessments.filter(a => a.confidence === "completo" && a.state !== "nao_encerrada");
  const late = evaluated.filter(a => a.state !== "cumprida_no_prazo");
  const recovered = late.filter(a => a.recoveredOn);
  const open = late.filter(a => (a.remainingSimulated ?? 0) > 0);
  const avg = recovered.length ? recovered.reduce((s, a) => s + lateDaysBetween(a.dueDate, a.recoveredOn ?? a.dueDate,
    z.loans.find(l => l.id === a.contractId)?.payment_type ?? "daily"), 0) / recovered.length : null;
  return { dueUntilToday: b.evaluatedClosed + b.unknownClosed, paidOnTime: b.onTime, paidLate: recovered.length,
    punctuality: { value: b.punctuality, status: b.confidence, notes: b.notes },
    avgLateDays: { value: avg === null ? null : Math.round(avg * 10) / 10, status: avg === null ? "indisponivel" : b.confidence },
    partialPayments: { value: b.partialAtDue, status: b.confidence },
    overdueOpen: { count: open.length, amount: open.reduce((s, a) => s + (zeroCents(a.remainingSimulated) ?? 0), 0) / 100 },
    unknownPaidDate: b.unknownClosed, historicalUnknown: b.unknownClosed, status: b.confidence,
    notes: [...b.notes, "Pontualidade independente após o Marco Zero; pendências anteriores não são penalizações."],
    presumedInitialOnTime, behavioral: b };
}

export async function fetchClientPaymentProfile(clientId: string, loanIds?: string[], period?: { from: string; to: string }): Promise<PaymentProfile> {
  return buildClientPaymentProfile(await fetchClientProfileData(clientId), loanIds, period);
}
