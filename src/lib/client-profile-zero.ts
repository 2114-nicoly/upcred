/** Pure context for the three profile builders. No activation, queries or writers. */
import type { ClientProfileData } from "./client-profile-data";
import { profileEventsAt } from "./profile-event-time";

export interface ProfileZeroActivation {
  id: string;
  admin_id: string;
  activated_at: string;
  financial_date: string;
  source_frontier: {
    loan_ids: string[];
    event_states: { id: string; reversed_at?: string | null }[];
    renegotiation_ids: string[];
  };
}
export interface ProfileZeroSnapshot {
  activation_id: string;
  admin_id: string;
  worker_id: string;
  client_id: string;
  loan_id: string;
  initial_condition: {
    loan: Record<string, any>;
    financial_base: Record<string, any>;
    installments: Record<string, any>[];
    payment_evidence: Record<string, any>[];
    initial_principal_remaining: unknown;
    initial_interest_remaining: unknown;
    calendar_basis: string;
  };
  evidence_notes?: string[];
}
export interface ProfileZeroContext {
  activation: ProfileZeroActivation;
  snapshots: ProfileZeroSnapshot[];
  /** Original future schedules proven by the caller; never infer from current paid state. */
  schedules?: Record<string, { complete: boolean; installments: Record<string, any>[] }>;
}

export function zeroDay(d: unknown): string { return typeof d === "string" ? d.slice(0, 10) : ""; }
export function validZeroDay(d: string): boolean {
  const x = new Date(`${d}T12:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(x.getTime()) && x.toISOString().slice(0, 10) === d;
}
/** Decimal boundaries avoid independent rounding of recurring fractional amounts. */
export function zeroCents(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || !/^[0-9]+(?:\.[0-9]+)?$/.test(String(v))) return null;
  const [whole, fraction = ""] = String(v).split(".");
  const c = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2)) + (Number(fraction[2] ?? 0) >= 5 ? 1n : 0n);
  return c <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(c) : null;
}

export function prepareProfileZero(data: ClientProfileData, loanIds?: string[]) {
  const z = data.profileZero;
  if (!z) throw new Error("Contexto do Marco Zero ausente.");
  const a = z.activation;
  if (!validZeroDay(a.financial_date) || !Number.isFinite(Date.parse(a.activated_at))) throw new Error("Fronteira do Marco Zero inválida.");
  const seen = new Set<string>();
  const snapshots = z.snapshots.filter(s => {
    if (s.client_id !== data.clientId || s.admin_id !== a.admin_id || s.activation_id !== a.id) return false;
    if (seen.has(s.loan_id)) throw new Error("Fotografia inicial duplicada.");
    seen.add(s.loan_id); return true;
  });
  const initial = new Map(snapshots.map(s => [s.loan_id, s]));
  const priorLoans = new Set(a.source_frontier.loan_ids);
  const priorEvents = new Map(a.source_frontier.event_states.map(e => [e.id, e]));
  const priorRenegs = new Set(a.source_frontier.renegotiation_ids);
  const selected = loanIds ? new Set(loanIds) : null;
  const live = new Map(data.loans.filter(l => l.client_id === data.clientId && l.admin_id === a.admin_id).map(l => [l.id, l]));
  const loans = [...live.values()].filter(l => initial.has(l.id) || !priorLoans.has(l.id));
  for (const s of snapshots) {
    const current = live.get(s.loan_id);
    if (current && current.worker_id !== s.worker_id) throw new Error("Contrato fora do trabalhador da fotografia inicial.");
  }
  for (const s of snapshots) if (!live.has(s.loan_id)) loans.push({ ...s.initial_condition.loan, id: s.loan_id,
    client_id: s.client_id, admin_id: s.admin_id, worker_id: s.worker_id, status: "unknown" });
  const kept = loans.filter(l => !selected || selected.has(l.id));
  const ids = new Set(kept.map(l => l.id));
  const notes = new Set<string>();
  // Only real gaps compromise indicators, and only for the affected contract ("*" = unlinked).
  const blocked = new Set<string>();
  const unique = new Map<string, any>();
  const operations = new Map<string, string>();
  for (const e of data.events) {
    if (e.client_id !== data.clientId || (e.admin_id && e.admin_id !== a.admin_id)) continue;
    if (e.loan_id && !ids.has(e.loan_id)) continue;
    if (priorEvents.has(e.id)) continue;
    if (!validZeroDay(zeroDay(e.cash_date))) {
      notes.add("Movimentação sem fronteira temporal comprovada."); blocked.add(e.loan_id ?? "*"); continue;
    }
    if (zeroDay(e.cash_date) < a.financial_date) notes.add("Operação posterior retroativa: dinheiro incluído no acumulado, sem avaliar comportamento anterior ao Marco Zero.");
    if (unique.has(e.id)) {
      if (JSON.stringify(unique.get(e.id)) !== JSON.stringify(e)) throw new Error("Evento duplicado com valores divergentes.");
      continue;
    }
    const op = e.metadata?.operation_id;
    if (op && e.event_type === "pagamento") {
      const key = `${e.loan_id}:${op}`;
      if (operations.has(key)) throw new Error("Recebimento regular duplicado na mesma operação.");
      operations.set(key, e.id);
    }
    unique.set(e.id, e);
  }
  const renegotiations = data.renegotiations.filter(r => !priorRenegs.has(r.id)
    && ids.has(r.original_loan_id));
  return { activation: a, snapshots: snapshots.filter(s => ids.has(s.loan_id)), initial, loans: kept,
    events: [...unique.values()], renegotiations, notes: [...notes], blocked };
}

/** Cash only; renewal absorption is not a regular receipt. Shared by all three tabs. */
export function zeroCash(e: any, events: any[]): number | null {
  if (e.event_type !== "pagamento") return 0;
  if (e.origin !== "renovacao" && e.origin !== "renegociacao") return zeroCents(e.amount_in);
  const linked = events.filter(r => r.event_type === "renovacao" &&
    (r.id === e.metadata?.renewal_event_id || r.metadata?.old_loan_id === e.loan_id) && r.cash_date === e.cash_date);
  return zeroCents(e.metadata?.renew_paid_amount ?? e.metadata?.client_paid_amount ??
    (linked.length === 1 ? linked[0].metadata?.renew_paid_amount : undefined));
}
export function zeroValidEvents(events: any[], end?: string): any[] { return profileEventsAt(events, end); }

/** Only reconcile changed frozen identities; never replay the pre-zero history. */
export function zeroInitialState(s: ProfileZeroSnapshot, currentEvents: any[], cut?: string) {
  const condition = s.initial_condition;
  const base = { ...condition.financial_base };
  const changed = condition.payment_evidence.filter(e => e.event_type === "pagamento" && !e.reversed_at).filter(e => {
    const current = currentEvents.find(c => c.id === e.id);
    return current?.reversed_at && (!cut || zeroDay(current.reversed_at) <= cut);
  });
  if (!changed.length) return { base, principal: condition.initial_principal_remaining, interest: condition.initial_interest_remaining, notes: [] as string[] };
  const amount = changed.map(e => zeroCash(e, condition.payment_evidence));
  const cash = zeroCents(base.regular_cash_received), principal = zeroCents(base.contractual_principal), interest = zeroCents(base.contracted_interest);
  const reversed = amount.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  if (base.cash_evidence !== "proven" || cash === null || principal === null || interest === null || amount.some(v => v === null) || reversed > cash) {
    // Total cash stays known when the reversed amounts are; only the interest/capital split is lost.
    const total = cash !== null && !amount.some(v => v === null) && reversed <= cash ? (cash - reversed) / 100 : null;
    return { base: { ...base, regular_cash_received: total, interest_received: null, capital_recovered: null }, principal: null, interest: null,
      notes: ["Estorno da base inicial sem divisão comprovável; valores desconhecidos, sem reconstrução antiga."] };
  }
  const retained = cash - reversed, retainedInterest = Math.min(retained, interest), retainedCapital = retained - retainedInterest;
  base.regular_cash_received = retained / 100;
  base.interest_received = retainedInterest / 100;
  base.capital_recovered = retainedCapital / 100;
  base.remaining_balance = ((zeroCents(base.remaining_balance) ?? 0) + reversed) / 100;
  return { base, principal: (principal - retainedCapital) / 100, interest: (interest - retainedInterest) / 100, notes: [] as string[] };
}
/**
 * Marco Zero como seleção inicial: mantém só os empréstimos capturados e os criados
 * depois da implantação, com todo o histórico vinculado a eles; ignora apenas os
 * contratos já encerrados antes. A data/hora da ativação não restringe cálculos.
 * Cada contrato capturado inicia uma referência própria, sem exigir o antecessor
 * encerrado; renovações posteriores continuam encadeadas normalmente.
 */
export function trackedProfileData(data: ClientProfileData): ClientProfileData {
  const z = data.profileZero;
  if (!z) return data;
  const captured = new Set(z.snapshots.filter(s => s.client_id === data.clientId && s.activation_id === z.activation.id).map(s => s.loan_id));
  const prior = new Set(z.activation.source_frontier.loan_ids);
  const loans = data.loans.filter(l => captured.has(l.id) || !prior.has(l.id)).map(l => captured.has(l.id)
    ? { ...l, renewed_from_loan_id: null } : l);
  const ids = new Set(loans.map(l => l.id));
  return { clientId: data.clientId, loans,
    events: data.events.filter(e => e.loan_id && ids.has(e.loan_id)),
    installments: data.installments.filter(i => ids.has(i.loan_id)),
    renegotiations: data.renegotiations.filter(r => ids.has(r.original_loan_id) && !captured.has(r.new_loan_id)) };
}
