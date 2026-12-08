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
import { supabase } from "@/integrations/supabase/client";
import { resolveInstallmentPaidDate } from "@/lib/installment-paid-date";
import type { IndicatorStatus } from "@/lib/client-financial-profile";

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
  const events = input.events
    .filter((e) => e.cash_date <= asOf && (!e.reversed_at || day(e.reversed_at) > asOf))
    .map((e) => ({ ...e, reversed_at: null }));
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

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function fetchAll<T>(build: (a: number, b: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let a = 0; ; a += 1000) {
    const { data, error } = await build(a, a + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function fetchClientPaymentProfile(clientId: string, loanIds?: string[], period?: { from: string; to: string }): Promise<PaymentProfile> {
  const allLoans = await fetchAll<PayLoan>((a, b) => supabase.from("loans")
    .select("id,client_id,status,payment_type,created_at,renewed_from_loan_id,is_imported_ongoing")
    .eq("client_id", clientId).order("created_at").order("id").range(a, b));
  const loans = loanIds ? allLoans.filter((l) => loanIds.includes(l.id)) : allLoans;
  const ids = loans.map((l) => l.id);
  const installments: PayInstallment[] = [];
  for (let k = 0; k < ids.length; k += 100) {
    const chunk = ids.slice(k, k + 100);
    installments.push(...await fetchAll<PayInstallment>((a, b) => supabase.from("installments")
      .select("id,loan_id,amount,paid_amount,due_date,status,is_penalty,paid_at")
      .in("loan_id", chunk).order("id").range(a, b)));
  }
  const events = await fetchAll<PayEvent>((a, b) => supabase.from("daily_events")
    .select("id,event_type,origin,loan_id,cash_date,created_at,reversed_at,metadata")
    .eq("client_id", clientId).eq("event_type", "pagamento").order("created_at").order("id").range(a, b));
  const today = localToday();
  if (period && period.to < today) {
    // Período passado: situação das parcelas na data final.
    const dates = await fetchAll<{ id: string; loan_date: string | null; created_at: string }>((a, b) => supabase.from("loans")
      .select("id,loan_date,created_at").eq("client_id", clientId).order("created_at").order("id").range(a, b));
    const loanDates = new Map(dates.map((d) => [d.id, (d.loan_date ?? d.created_at).slice(0, 10)]));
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
