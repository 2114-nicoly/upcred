/**
 * Perfil Financeiro do Cliente — cálculo centralizado, SOMENTE LEITURA.
 *
 * Regras (auditorias do Perfil Financeiro):
 * - Valores em centavos inteiros; nada é gravado.
 * - Eventos estornados (reversed_at) e eventos de estorno são ignorados:
 *   todo estorno de pagamento é integral, então excluir o original basta.
 * - Saldo absorvido em renovação/renegociação NÃO é recebimento nem capital
 *   novo: capital adicional = dinheiro efetivamente liberado.
 * - Pagamento de renovação: recebido = renew_paid_amount gravado; no formato
 *   antigo, valor do pagamento − (principal do novo contrato − liberado).
 * - Pagamentos normais de parcelas: divisão proporcional entre juros e
 *   capital pela composição de cada contrato, inclusive em parciais. Em
 *   renovação/renegociação, o novo contrato herda como capital apenas o
 *   principal ainda pendente do anterior; juros pendentes rolados continuam
 *   sendo juros. Pagamentos explícitos só de juros, quitações e descontos
 *   mantêm suas destinações próprias.
 * - Valor já pago antes da importação entra uma vez no total recebido, mas não
 *   tem divisão juros/capital: esse contrato e seus sucessores ficam parciais.
 * - Contratos cancelados não contam.
 * - Multas = recebimento_multa não estornados; nunca entram nos juros.
 * - Saldo devedor = soma de loans.remaining_balance dos contratos ativos.
 */
import { fetchClientProfileData, type ClientProfileData } from "@/lib/client-profile-data";
import { profileEventsAt, profileToday } from "@/lib/profile-event-time";
import { prepareProfileZero, trackedProfileData, zeroCash, zeroCents, zeroDay, validZeroDay, zeroInitialState } from "./client-profile-zero";

export type IndicatorStatus = "completo" | "parcial" | "indisponivel";
export interface Indicator {
  value: number | null;
  status: IndicatorStatus;
  notes: string[];
  /**
   * Limites comprováveis quando o valor é parcial (juros, capital recuperado;
   * no percentual só `min`). Cada um é um limite próprio: o mínimo de juros e
   * o mínimo de capital não se somam como valores exatos.
   */
  min?: number | null;
  max?: number | null;
}

export interface ProfileLoan {
  id: string;
  client_id: string;
  admin_id?: string | null;
  amount: unknown;
  total_amount: unknown;
  remaining_balance: unknown;
  status: string;
  created_at: string;
  loan_date?: string | null;
  renewed_from_loan_id?: string | null;
  is_imported_ongoing?: boolean | null;
  amount_already_paid?: unknown;
}
export interface ProfileEvent {
  id: string;
  event_type: string;
  origin?: string | null;
  client_id?: string | null;
  loan_id?: string | null;
  amount_in?: unknown;
  amount_out?: unknown;
  reversed_at?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  cash_date?: string | null;
}
export interface ProfileRenegotiation {
  original_loan_id: string;
  new_loan_id: string | null;
  released_to_client: unknown;
}
export interface ClientFinancialInput {
  clientId: string;
  loans: ProfileLoan[];
  events: ProfileEvent[];
  renegotiations: ProfileRenegotiation[];
}
export interface ClientFinancialProfile {
  clientId: string;
  capitalOriginal: Indicator;
  capitalAdicional: Indicator;
  capitalTotal: Indicator;
  /** Maior capital efetivamente disponibilizado em cada ciclo, somado entre ciclos independentes. */
  capitalReferencia?: Indicator;
  capitalRecuperado: Indicator;
  jurosRecebidos: Indicator;
  multasRecebidas: Indicator;
  totalRecebido: Indicator;
  saldoDevedor: Indicator;
  percentualJuros: Indicator;
  /** Pagamentos do cliente sem contrato vinculado (preenchido na busca). */
  unlinkedPayments?: number;
  /** Frozen initial values are not movements of a selected period. No UI integration. */
  zeroBaseline?: Record<string, Indicator>;
}

const ACTIVE = new Set(["open", "overdue"]);

/** Converte para centavos; null quando inválido ou negativo. */
export function toCents(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
const fromCents = (c: number) => c / 100;

function make(value: number | null, partial: boolean, notes: Set<string>): Indicator {
  if (value === null) return { value: null, status: "indisponivel", notes: [...notes] };
  return { value: fromCents(value), status: partial ? "parcial" : "completo", notes: [...notes] };
}

export interface ProfileOptions {
  /**
   * Reconstrói juros/capital de importados quitados integralmente em dinheiro
   * (juros = total − principal). Desligado nos cortes de período, porque a
   * distribuição temporal desses juros é desconhecida.
   */
  reconstructImported?: boolean;
}

export function computeClientFinancialProfile(input: ClientFinancialInput, opts: ProfileOptions = {}): ClientFinancialProfile {
  const reconstructImported = opts.reconstructImported ?? true;
  const { clientId } = input;
  // Isolamento: só contratos e eventos do próprio cliente.
  const loans = input.loans
    .filter((l) => l.client_id === clientId && l.status !== "cancelled")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const loanById = new Map(loans.map((l) => [l.id, l]));
  const events = input.events.filter(
    (e) => !e.reversed_at && (e.client_id === clientId || (e.loan_id && loanById.has(e.loan_id))),
  );
  const eventById = new Map(events.map((e) => [e.id, e]));
  const renegByNew = new Map(
    input.renegotiations.filter((r) => r.new_loan_id).map((r) => [r.new_loan_id as string, r]),
  );
  const childOf = new Map<string, ProfileLoan>();
  for (const l of loans) if (l.renewed_from_loan_id) childOf.set(l.renewed_from_loan_id, l);

  const n = {
    capOrig: new Set<string>(), capAdd: new Set<string>(), split: new Set<string>(),
    received: new Set<string>(), penalty: new Set<string>(), balance: new Set<string>(), capRef: new Set<string>(),
  };
  let capOrig = 0, capAdd = 0, capAddUnknown = false;

  // Dinheiro liberado em cada contrato sucessor (renovação/renegociação).
  const releasedFor = (loan: ProfileLoan): number | null => {
    const reneg = renegByNew.get(loan.id);
    if (reneg) return toCents(reneg.released_to_client);
    const ev = events.find(
      (e) => e.event_type === "renovacao" &&
        (e.metadata?.new_loan_id === loan.id || e.loan_id === loan.id),
    ) ?? events.find((e) => e.event_type === "emprestimo_novo" && e.loan_id === loan.id);
    return ev ? toCents(ev.amount_out) : null;
  };

  // ---- Capital
  const released = new Map<string, number | null>();
  for (const l of loans) {
    const isSuccessor = !!l.renewed_from_loan_id || renegByNew.has(l.id);
    if (!isSuccessor) {
      const c = toCents(l.amount);
      if (c === null) { capAddUnknown = true; n.capOrig.add("Contrato sem valor principal válido."); continue; }
      capOrig += c;
    } else {
      const r = releasedFor(l);
      released.set(l.id, r);
      if (r === null) { capAddUnknown = true; n.capAdd.add("Renovação/renegociação sem valor liberado registrado."); }
      else capAdd += r;
    }
  }

  // ---- Recebimentos efetivos por contrato e destinação analítica
  type LoanReceipts = { normal: number; interestOnly: number; settlement: number; invalid: boolean };
  const emptyReceipts = (): LoanReceipts => ({ normal: 0, interestOnly: 0, settlement: 0, invalid: false });
  const receiptsByLoan = new Map<string, LoanReceipts>();
  const receiptTotal = (r: LoanReceipts) => r.invalid ? NaN : r.normal + r.interestOnly + r.settlement;
  let received = 0, receivedPartial = false, unlinked = 0;
  for (const e of events) {
    if (e.event_type !== "pagamento") continue;
    if (!e.loan_id || !loanById.has(e.loan_id)) {
      if (!e.loan_id) { unlinked++; receivedPartial = true; }
      continue;
    }
    let cash: number | null;
    if (e.origin === "renovacao") {
      const child = childOf.get(e.loan_id);
      const ren = eventById.get(String(e.metadata?.renewal_event_id ?? "")) ??
        events.find((r) => r.event_type === "renovacao" && r.metadata?.renew_paid_amount !== undefined &&
          (r.metadata?.old_loan_id === e.loan_id || (!!child && (r.loan_id === child.id || r.metadata?.new_loan_id === child.id))));
      const paid = ren ? toCents(ren.metadata?.renew_paid_amount) : null;
      if (paid !== null) cash = paid;
      else {
        const rel = child ? released.get(child.id) ?? releasedFor(child) : null;
        const childAmt = child ? toCents(child.amount) : null;
        const ain = toCents(e.amount_in);
        cash = rel !== null && childAmt !== null && ain !== null ? ain - (childAmt - rel) : null;
        if (cash !== null && cash < -1) cash = null;
        if (cash !== null) cash = Math.max(0, cash);
      }
      if (cash === null) {
        receivedPartial = true;
        n.received.add("Renovação antiga sem divisão entre valor pago e absorvido.");
        n.split.add("Renovação antiga sem divisão entre valor pago e absorvido.");
        receiptsByLoan.set(e.loan_id, { ...emptyReceipts(), invalid: true });
        continue;
      }
    } else {
      cash = toCents(e.amount_in);
      if (cash === null) { receivedPartial = true; continue; }
    }
    received += cash;
    const receipts = receiptsByLoan.get(e.loan_id) ?? emptyReceipts();
    if (e.origin === "renovacao" || e.metadata?.payment_mode === "interest_only" || e.metadata?.interest_only === true)
      receipts.interestOnly += cash;
    else if (e.origin === "quitacao") receipts.settlement += cash;
    else receipts.normal += cash;
    receiptsByLoan.set(e.loan_id, receipts);
  }
  if (unlinked) n.received.add(`${unlinked} pagamento(s) sem contrato vinculado ficaram de fora.`);

  // Valor pago antes da importação: entra uma vez, sem divisão juros/capital.
  const prepaidLoans = new Set<string>();
  const prepaidCents = new Map<string, number>();
  for (const l of loans) {
    const pre = l.is_imported_ongoing ? toCents(l.amount_already_paid) ?? 0 : 0;
    if (pre > 0) {
      received += pre;
      prepaidLoans.add(l.id);
      prepaidCents.set(l.id, pre);
      receivedPartial = true;
      n.received.add("Inclui valor pago antes da importação (sem detalhamento).");
      n.split.add("Valor pago antes da importação sem divisão entre juros e capital.");
    }
  }

  // ---- Proporção contratual para parcelas normais; destinações explícitas preservadas
  let interest = 0, capRec = 0, splitPartial = capAddUnknown, reconstructed = 0;
  const state = new Map<string, { ok: boolean; capBase: number; capRec: number }>();
  // Uma divisão por acumulado evita arredondamentos diferentes por evento ou duplicidade nos períodos.
  const proportionalInterest = (cash: number, interestBase: number, total: number) =>
    cash <= 0 || interestBase <= 0 || total <= 0 ? 0 : Math.min(interestBase, Math.round(cash * interestBase / total));
  // Limites por contrato (centavos): base de capital [bLo,bHi] e capital recuperado [cLo,cHi].
  type Bounds = { bLo: number; bHi: number; cLo: number; cHi: number };
  const bounds = new Map<string, Bounds | null>();
  let iMinP = 0, iMaxP = 0, cMinP = 0, cMaxP = 0, maxUnknown = false, boundedLoans = 0;
  /** Limita somente a parte cuja divisão anterior à importação não é comprovada. */
  const partialBounds = (l: ProfileLoan, total: number | null, amount: number | null, receipts: LoanReceipts): Bounds | null => {
    if (total === null || amount === null || receipts.invalid || total < amount || total <= 0) return null;
    let bLo = amount, bHi = amount;
    const reneg = renegByNew.get(l.id);
    const parentId = reneg?.original_loan_id ?? l.renewed_from_loan_id ?? null;
    if (parentId) {
      const rel = released.get(l.id) ?? null;
      if (rel === null) return null;
      if (rel < amount) {
        const pb = bounds.get(parentId);
        if (!pb) return null;
        const absorbed = amount - rel;
        const pendLo = Math.max(0, pb.bLo - pb.cHi), pendHi = Math.max(0, pb.bHi - pb.cLo);
        bLo = rel + Math.min(absorbed, pendLo); bHi = rel + Math.min(absorbed, pendHi);
      }
    }
    if (bLo > total) return null;
    bHi = Math.min(bHi, total);
    const pre = prepaidCents.get(l.id) ?? 0;
    const candidates = [bLo, bHi].flatMap(capBase => [false, true].map(preInterestFirst => {
      const interestBase = total - capBase;
      const preInterest = preInterestFirst ? Math.min(pre, interestBase) : Math.max(0, pre - capBase);
      const preCapital = pre - preInterest;
      const normalInterest = proportionalInterest(receipts.normal, interestBase, total);
      const normalCapital = Math.min(receipts.normal - normalInterest, Math.max(0, capBase - preCapital));
      const settlementInterest = Math.min(receipts.settlement,
        Math.max(0, interestBase - preInterest - normalInterest - receipts.interestOnly));
      const settlementCapital = Math.min(receipts.settlement - settlementInterest,
        Math.max(0, capBase - preCapital - normalCapital));
      return { i: preInterest + normalInterest + receipts.interestOnly + settlementInterest,
        c: preCapital + normalCapital + settlementCapital };
    }));
    const iLo = Math.min(...candidates.map(v => v.i)), iHi = Math.max(...candidates.map(v => v.i));
    const cLo = Math.min(...candidates.map(v => v.c)), cHi = Math.max(...candidates.map(v => v.c));
    iMinP += iLo; iMaxP += iHi; cMinP += cLo; cMaxP += cHi; boundedLoans++;
    return { bLo, bHi, cLo, cHi };
  };

  // ---- Capital de referência: maior capital realmente exposto em cada ciclo.
  // Capital recuperado e reemprestado na renovação não soma de novo; juros e
  // dívida incorporados nunca aumentam a referência (capBase já os exclui).
  const cycleRef = new Map<string, number>(), rootOfLoan = new Map<string, string>();
  let refUnknown = false;
  const trackRef = (l: ProfileLoan, cap: number | null, proven = true) => {
    const root = rootOfLoan.get(renegByNew.get(l.id)?.original_loan_id ?? l.renewed_from_loan_id ?? "") ?? l.id;
    rootOfLoan.set(l.id, root);
    if (root === l.id) { cap = toCents(l.amount); proven = cap !== null; }
    if (!proven) {
      refUnknown = true;
      n.capRef.add(root === l.id ? "Contrato sem valor principal válido."
        : "Renovação sem composição comprovada do aumento de capital; apenas o capital comprovado entra na referência.");
    }
    if (cap !== null) cycleRef.set(root, Math.max(cycleRef.get(root) ?? 0, cap));
  };

  for (const l of loans) {
    const total = toCents(l.total_amount);
    const amount = toCents(l.amount);
    const parentId = l.renewed_from_loan_id ?? null;
    const receipts = receiptsByLoan.get(l.id) ?? emptyReceipts();
    const cashHere = receiptTotal(receipts);
    // Importado com pagamento prévio: exato só se quitado integralmente em
    // dinheiro (prévio + recebido = total, sem desconto nem saldo absorvido).
    if (prepaidLoans.has(l.id) && reconstructImported && total !== null && amount !== null && total >= amount
      && l.status === "paid" && !Number.isNaN(cashHere) && (prepaidCents.get(l.id) as number) + cashHere === total) {
      const child = childOf.get(l.id);
      const childRel = child ? released.get(child.id) ?? null : null;
      const childAmt = child ? toCents(child.amount) : null;
      if (!child || (childRel !== null && childAmt !== null && childRel >= childAmt)) {
        interest += total - amount; capRec += amount;
        state.set(l.id, { ok: true, capBase: amount, capRec: amount });
        bounds.set(l.id, { bLo: amount, bHi: amount, cLo: amount, cHi: amount });
        trackRef(l, amount);
        reconstructed++;
        continue;
      }
    }
    let ok = total !== null && amount !== null && !prepaidLoans.has(l.id);
    let capBase = amount ?? 0;
    if (ok && (parentId || renegByNew.has(l.id))) {
      const reneg = renegByNew.get(l.id);
      const pState = state.get(reneg?.original_loan_id ?? parentId ?? "");
      const rel = released.get(l.id) ?? null;
      // Sem saldo absorvido o contrato não herda nada do anterior: cálculo independente.
      if (rel !== null && amount !== null && rel >= amount) capBase = amount;
      else if (!pState || !pState.ok || rel === null) ok = false;
      else {
        const principalPending = Math.max(0, pState.capBase - pState.capRec);
        const absorbed = Math.max(0, (amount as number) - rel);
        capBase = rel + Math.min(absorbed, principalPending);
      }
    }
    if (!ok || receipts.invalid || capBase > (total as number)) {
      state.set(l.id, { ok: false, capBase: 0, capRec: 0 });
      splitPartial = true;
      const b = partialBounds(l, total, amount, receipts);
      bounds.set(l.id, b);
      trackRef(l, b ? b.bLo : null, !!b && b.bLo === b.bHi);
      if (!b) maxUnknown = true;
      continue;
    }
    const interestBase = (total as number) - capBase;
    const normalInterest = proportionalInterest(receipts.normal, interestBase, total as number);
    const normalCapital = Math.min(receipts.normal - normalInterest, capBase);
    const settlementInterest = Math.min(receipts.settlement,
      Math.max(0, interestBase - normalInterest - receipts.interestOnly));
    const settlementCapital = Math.min(receipts.settlement - settlementInterest,
      Math.max(0, capBase - normalCapital));
    const i = normalInterest + receipts.interestOnly + settlementInterest;
    const c = normalCapital + settlementCapital;
    interest += i; capRec += c;
    state.set(l.id, { ok: true, capBase, capRec: c });
    bounds.set(l.id, { bLo: capBase, bHi: capBase, cLo: c, cHi: c });
    trackRef(l, capBase);
  }
  if (!splitPartial) n.split.delete("Valor pago antes da importação sem divisão entre juros e capital.");
  if (reconstructed) n.split.add(`${reconstructed} contrato(s) importado(s) quitado(s) em dinheiro: juros = total contratado − principal.`);
  if (splitPartial && !n.split.size) n.split.add("Contrato(s) sem base suficiente para separar juros e capital.");

  // ---- Multas
  let penalties = 0;
  for (const e of events) {
    if (e.event_type !== "recebimento_multa") continue;
    const c = toCents(e.amount_in);
    if (c !== null) penalties += c;
  }
  n.penalty.add("Somente multas recebidas registradas no histórico atual.");

  // ---- Saldo devedor
  let balance = 0;
  for (const l of loans) if (ACTIVE.has(l.status)) balance += toCents(l.remaining_balance) ?? 0;

  const capTotal = capOrig + capAdd;
  const pctPartial = splitPartial;
  const capRef = [...cycleRef.values()].reduce((s, v) => s + v, 0);
  const pct = capRef > 0 ? Math.round((interest / capRef) * 10000) / 100 : null;
  const pctInd: Indicator = pct === null
    ? { value: null, status: "indisponivel", notes: ["Sem capital emprestado."] }
    : { value: pct, status: pctPartial ? "parcial" : "completo", notes: [...n.split] };
  const capComplete = !refUnknown;
  const withBounds = (ind: Indicator, exact: number, lo: number, hi: number): Indicator =>
    ind.status !== "parcial" || !boundedLoans ? ind
      : { ...ind, min: fromCents(exact + lo), max: maxUnknown ? null : fromCents(exact + hi) };
  if (pctPartial && pct !== null && capComplete && boundedLoans)
    pctInd.min = Math.round(((interest + iMinP) / capRef) * 10000) / 100;

  return {
    clientId,
    capitalOriginal: make(capOrig, n.capOrig.size > 0, n.capOrig),
    capitalAdicional: make(capAdd, capAddUnknown, n.capAdd),
    capitalTotal: make(capTotal, capAddUnknown || n.capOrig.size > 0, new Set([...n.capOrig, ...n.capAdd])),
    capitalReferencia: make(capRef, refUnknown, n.capRef),
    capitalRecuperado: withBounds(make(capRec, splitPartial, n.split), capRec, cMinP, cMaxP),
    jurosRecebidos: withBounds(make(interest, splitPartial, n.split), interest, iMinP, iMaxP),
    multasRecebidas: make(penalties, true, n.penalty),
    totalRecebido: make(received + penalties, receivedPartial, n.received),
    saldoDevedor: make(balance, false, n.balance),
    percentualJuros: pctInd,
  };
}


/** Busca (somente leitura, sob as permissões do usuário) e calcula o perfil. */
/** loanIds: restringe a um ciclo (contratos, seus eventos e renegociações). */
export interface Period { from: string; to: string }

const dayBefore = (d: string) => { const x = new Date(`${d}T12:00:00`); x.setDate(x.getDate() - 1);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };

/** Histórico como estava ao fim do dia `date` (contratos e eventos até essa data). */
const evDate = (e: ProfileEvent) => (e.cash_date ?? e.created_at ?? "").slice(0, 10);
const loanDate = (l: ProfileLoan) => (l.loan_date ?? l.created_at).slice(0, 10);

/**
 * Pagamento com data anterior à data do contrato é confiável quando está
 * vinculado ao contrato, traz o detalhe por parcela, não é de renovação e foi
 * registrado depois que o contrato já existia no sistema.
 */
export function isReliableEarlyPayment(e: ProfileEvent, loan: ProfileLoan | undefined): boolean {
  if (!loan || e.event_type !== "pagamento" || e.origin === "renovacao") return false;
  if (!Array.isArray(e.metadata?.affected_installments)) return false;
  return !!e.created_at && e.created_at >= loan.created_at;
}

/** Histórico até o fim do dia `date`. Com `forPayments`, contratos com pagamento antecipado confiável entram na data do pagamento. */
function cutAt(input: ClientFinancialInput, date: string, forPayments = false): ClientFinancialInput {
  const byId = new Map(input.loans.map((l) => [l.id, l]));
  const early = new Set<string>();
  if (forPayments) for (const e of input.events) {
    const l = e.loan_id ? byId.get(e.loan_id) : undefined;
    if (l && evDate(e) <= date && evDate(e) < loanDate(l) && isReliableEarlyPayment(e, l)) early.add(l.id);
  }
  const loans = input.loans.filter((l) => loanDate(l) <= date || early.has(l.id));
  const ids = new Set(loans.map((l) => l.id));
  return { clientId: input.clientId, loans,
    events: input.events.filter((e) => evDate(e) <= date),
    renegotiations: input.renegotiations.filter((r) => !r.new_loan_id || ids.has(r.new_loan_id)) };
}
const worst = (a: IndicatorStatus, b: IndicatorStatus): IndicatorStatus =>
  a === "indisponivel" || b === "indisponivel" ? "indisponivel" : a === "parcial" || b === "parcial" ? "parcial" : "completo";
function diff(a: Indicator, b: Indicator): Indicator {
  const status = worst(a.status, b.status);
  const value = a.value === null || b.value === null ? null : Math.round(a.value * 100 - b.value * 100) / 100;
  return { value: status === "indisponivel" ? null : value, status: value === null ? "indisponivel" : status, notes: [...new Set([...a.notes, ...b.notes])] };
}

/**
 * Movimentações do período = acumulado até o fim − acumulado até a véspera.
 * A divisão proporcional roda sobre todo o histórico anterior, nunca sobre
 * os pagamentos do período isolados. Saldo devedor e percentual seguem o
 * perfil acumulado (atual).
 */
export function computePeriodFinancialProfile(input: ClientFinancialInput, period: Period): ClientFinancialProfile {
  const full = computeClientFinancialProfile(input);
  // Both cumulative cuts use validity at the selected END, not at their own date.
  // Otherwise a reversal during the period could become a negative receipt.
  const temporal = { ...input, events: profileEventsAt(input.events, period.to < profileToday() ? period.to : undefined) };
  const before = dayBefore(period.from);
  // Capital pela data do contrato (liberação nunca antecipada).
  const capEnd = computeClientFinancialProfile(cutAt(temporal, period.to));
  const capStart = computeClientFinancialProfile(cutAt(temporal, before));
  // Recebimentos pela data efetiva quando o pagamento antecipado é confiável.
  const noRec = { reconstructImported: false };
  const payEnd = computeClientFinancialProfile(cutAt(temporal, period.to, true), noRec);
  const payStart = computeClientFinancialProfile(cutAt(temporal, before, true), noRec);
  const out = { ...full };
  for (const key of ["capitalOriginal", "capitalAdicional", "capitalTotal", "capitalReferencia"] as const) out[key] = diff(capEnd[key], capStart[key]);
  for (const key of ["capitalRecuperado", "jurosRecebidos", "multasRecebidas", "totalRecebido"] as const) out[key] = diff(payEnd[key], payStart[key]);

  // Pagamentos antecipados não confiáveis: contam na data do contrato, sinalizados.
  const byId = new Map(input.loans.map((l) => [l.id, l]));
  const unreliable = temporal.events.filter((e) => {
    const l = e.loan_id ? byId.get(e.loan_id) : undefined;
    return !e.reversed_at && e.event_type === "pagamento" && l && evDate(e) < loanDate(l) && !isReliableEarlyPayment(e, l);
  }).length;
  if (unreliable) {
    const note = `${unreliable} pagamento(s) com data anterior ao contrato, sem vínculo confiável, contados na data do contrato.`;
    for (const key of ["capitalRecuperado", "jurosRecebidos", "totalRecebido"] as const)
      out[key] = { ...out[key], status: out[key].status === "completo" ? "parcial" : out[key].status, notes: [note, ...out[key].notes] };
  }
  return out;
}

export function buildClientFinancialProfile(data: ClientProfileData, loanIds?: string[], period?: Period): ClientFinancialProfile {
  const initialReference = new Set(data.profileZero?.snapshots
    .filter(s => s.client_id === data.clientId && s.activation_id === data.profileZero?.activation.id)
    .map(s => s.loan_id) ?? []);
  if (data.profileZero) data = trackedProfileData(data);
  const { clientId } = data;
  const loans = data.loans as ProfileLoan[];
  const events = data.events as ProfileEvent[];
  const renegotiations = data.renegotiations as ProfileRenegotiation[];
  const unlinkedPayments = events.filter((e) => e.event_type === "pagamento" && !e.reversed_at && !e.loan_id).length;
  let result: ClientFinancialProfile;
  if (loanIds) {
    const set = new Set(loanIds);
    const scoped = { clientId,
      loans: loans.filter((l) => set.has(l.id)),
      events: events.filter((e) => !!e.loan_id && set.has(e.loan_id)),
      renegotiations: renegotiations.filter((r) => set.has(r.original_loan_id)) };
    result = { ...(period ? computePeriodFinancialProfile(scoped, period) : computeClientFinancialProfile(scoped)), unlinkedPayments };
  } else {
    const input = { clientId, loans, events, renegotiations };
    result = { ...(period ? computePeriodFinancialProfile(input, period) : computeClientFinancialProfile(input)), unlinkedPayments };
  }
  if (result && loans.some(l => initialReference.has(l.id))) {
    const note = "Capital inicial do Marco Zero: valor original do contrato acompanhado, usado como referência analítica.";
    for (const key of ["capitalOriginal", "capitalTotal", "capitalReferencia"] as const)
      result[key] = { ...result[key], notes: [...result[key].notes, note] };
  }
  return result;
}

function buildZeroFinancialProfile(data: ClientProfileData, loanIds?: string[], period?: Period): ClientFinancialProfile {
  const z = prepareProfileZero(data, loanIds);
  if (period && (!validZeroDay(period.from) || !validZeroDay(period.to) || period.from > period.to)) throw new Error("Período inválido.");
  const baselineKeys = ["contractual_principal", "contracted_interest", "regular_cash_received", "interest_received", "capital_recovered", "remaining_balance", "installment_paid_total"] as const;
  const baseline: Record<string, Indicator> = {};
  for (const key of baselineKeys) {
    const values = z.snapshots.map(s => zeroCents(s.initial_condition.financial_base[key]));
    baseline[key] = { value: values.some(v => v === null) && values.every(v => v === null) ? null : values.reduce<number>((sum, v) => sum + (v ?? 0), 0) / 100,
      status: values.some(v => v === null) ? (values.some(v => v !== null) ? "parcial" : "indisponivel") : "completo",
      notes: values.some(v => v === null) ? ["Valor inicial sem comprovação suficiente; não reconstruído."] : [] };
  }
  const calculate = (cut?: string, validityEnd?: string, includeBaseline = true) => {
    // The same end-date reversal validity governs BOTH cumulative bases.
    const bases = new Map(z.snapshots.map(s => [s.loan_id, zeroInitialState(s, data.events, validityEnd)]));
    const raw = profileEventsAt(z.events, validityEnd).filter(e => !cut || zeroDay(e.cash_date) <= cut);
    // Frozen contracts are always tracked; retroactive post-zero receipts count in their own financial dates.
    const included = z.loans.filter(l => !cut || z.initial.has(l.id) || zeroDay(l.loan_date ?? l.created_at) <= cut);
    const ids = new Set(included.map(l => l.id));
    const normalizedEvents = raw.filter(e => !e.loan_id || ids.has(e.loan_id)).map(e => e.event_type === "pagamento" ?
      { ...e, origin: "marco_zero", amount_in: (() => { const c = zeroCash(e, raw); return c === null ? null : c / 100; })() } : e);
    const synthetic = included.map(l => {
      const s = z.initial.get(l.id);
      if (!s) return { ...l, amount: l.is_imported_ongoing ? null : l.amount, amount_already_paid: 0 };
      const b = bases.get(s.loan_id);
      return { ...l, amount: b?.principal, total_amount: b?.base.remaining_balance,
        renewed_from_loan_id: null, is_imported_ongoing: false, amount_already_paid: 0,
        loan_date: raw.filter(e => e.loan_id === l.id).reduce((d, e) => validZeroDay(zeroDay(e.cash_date)) && zeroDay(e.cash_date) < d ? zeroDay(e.cash_date) : d, z.activation.financial_date) };
    });
    const result = computeClientFinancialProfile({ clientId: data.clientId, loans: synthetic, events: normalizedEvents,
      renegotiations: z.renegotiations.filter(r => ids.has(r.original_loan_id) && (!r.new_loan_id || ids.has(r.new_loan_id))) }, { reconstructImported: false });
    // Replace synthetic seed capital with contractual INITIAL capital, never count remaining debt as new lending.
    const initialValues = includeBaseline ? z.snapshots.filter(s => ids.has(s.loan_id)).map(s => zeroCents(s.initial_condition.financial_base.contractual_principal)) : [];
    const initialCapital = initialValues.reduce<number>((sum, v) => sum + (v ?? 0), 0);
    const successorIds = new Set(z.renegotiations.map(r => r.new_loan_id));
    const newOriginal = included.filter(l => !z.initial.has(l.id) && !l.renewed_from_loan_id && !successorIds.has(l.id))
      .filter(l => l.status !== "cancelled" && !l.is_imported_ongoing).reduce((sum, l) => sum + (zeroCents(l.amount) ?? 0), 0);
    const unknownCapital = initialValues.some(v => v === null) || included.some(l => !z.initial.has(l.id) && (l.is_imported_ongoing || zeroCents(l.amount) === null));
    result.capitalOriginal = { value: (initialCapital + newOriginal) / 100, status: unknownCapital ? "parcial" : "completo", notes: ["Inclui valores contratuais iniciais; saldo inicial não é nova liberação."] };
    const additions = included.filter(l => !z.initial.has(l.id) && (l.renewed_from_loan_id || successorIds.has(l.id))).map(l => {
      const reneg = z.renegotiations.find(r => r.new_loan_id === l.id);
      const ev = raw.find(e => (e.event_type === "renovacao" && (e.metadata?.new_loan_id === l.id || e.loan_id === l.id)) || (e.event_type === "emprestimo_novo" && e.loan_id === l.id));
      return zeroCents(reneg ? reneg.released_to_client : ev?.amount_out);
    });
    result.capitalAdicional = { value: additions.reduce<number>((sum, v) => sum + (v ?? 0), 0) / 100,
      status: additions.some(v => v === null) ? "parcial" : "completo", notes: additions.some(v => v === null) ? ["Liberação adicional não comprovada."] : [] };
    result.capitalTotal = { ...result.capitalAdicional, status: unknownCapital ? "parcial" : result.capitalAdicional.status, value: (initialCapital + newOriginal) / 100 + (result.capitalAdicional.value ?? 0) };
    for (const [key, baseKey] of (includeBaseline ? [["capitalRecuperado", "capital_recovered"], ["jurosRecebidos", "interest_received"], ["totalRecebido", "regular_cash_received"]] as const : [])) {
      const values = z.snapshots.filter(s => ids.has(s.loan_id)).map(s => zeroCents(bases.get(s.loan_id)?.base[baseKey]));
      const ind = result[key];
      const addition = values.reduce<number>((sum, v) => sum + (v ?? 0), 0) / 100;
      const unavailable = values.length > 0 && values.every(v => v === null) && !ind.value;
      result[key] = { ...ind, value: ind.value === null || unavailable ? null : ind.value + addition,
        status: unavailable ? "indisponivel" : values.some(v => v === null) ? "parcial" : ind.status,
        notes: [...ind.notes, ...(values.some(v => v === null) ? ["Base inicial desconhecida; apenas valores comprovados são somados."] : [])],
        ...(ind.min != null ? { min: ind.min + addition } : {}), ...(ind.max != null ? { max: ind.max + addition } : {}) };
    }
    // Post-zero penalty receipts have complete event coverage, unlike legacy full-history inference.
    result.multasRecebidas = { ...result.multasRecebidas, status: "completo", notes: [] };
    const initialNotes = [...bases.values()].flatMap(b => b.notes);
    if (includeBaseline && initialNotes.length) for (const key of ["capitalRecuperado", "jurosRecebidos"] as const)
      result[key] = { value: null, status: "indisponivel", notes: initialNotes };
    return result;
  };
  const full = calculate();
  // Always current: debt is not rebuilt from a period or seed.
  const debt = z.loans.filter(l => ACTIVE.has(l.status)).map(l => zeroCents(l.remaining_balance));
  full.saldoDevedor = { value: debt.reduce<number>((s, v) => s + (v ?? 0), 0) / 100,
    status: debt.some(v => v === null) ? "parcial" : "completo", notes: ["Saldo devedor atual, fora do período selecionado."] };
  const cap = full.capitalTotal.value;
  full.percentualJuros = { value: cap && full.jurosRecebidos.status === "completo" && full.capitalTotal.status === "completo" ? Math.round((full.jurosRecebidos.value ?? 0) * 10000 / cap) / 100 : null,
    status: cap && full.jurosRecebidos.status === "completo" && full.capitalTotal.status === "completo" ? "completo" : "indisponivel", notes: full.jurosRecebidos.notes };
  const out = { ...full, zeroBaseline: baseline };
  if (period) {
    const validity = period.to < profileToday() ? period.to : undefined;
    const start = calculate(dayBefore(period.from), validity, false), end = calculate(period.to, validity, false);
    for (const key of ["capitalOriginal", "capitalAdicional", "capitalTotal", "capitalRecuperado", "jurosRecebidos", "multasRecebidas", "totalRecebido"] as const) {
      out[key] = diff(end[key], start[key]);
      // Frozen amounts never enter period movements, even when initial cash is unknown or reversed.
    }
  }
  const missingCash = z.events.some(e => e.event_type === "pagamento" && zeroCash(e, z.events) === null);
  const unlinked = z.events.filter(e => e.event_type === "pagamento" && !e.loan_id).length;
  const blocked = z.blocked.has("*") || z.loans.some(l => z.blocked.has(l.id));
  const notes = [...(blocked ? z.notes : []), ...(missingCash ? ["Operação sem dinheiro recebido comprovado; absorção não foi contada."] : []), ...(unlinked ? ["Recebimentos sem contrato não foram atribuídos ao ciclo."] : [])];
  if (notes.length) for (const key of ["capitalRecuperado", "jurosRecebidos", "totalRecebido", "percentualJuros"] as const) {
    out[key] = { ...out[key], status: out[key].value === null ? "indisponivel" : "parcial", notes: [...out[key].notes, ...notes] };
  }
  if (!blocked && z.notes.length) out.totalRecebido = { ...out.totalRecebido, notes: [...out.totalRecebido.notes, ...z.notes] };
  return { ...out, unlinkedPayments: unlinked };
}

export async function fetchClientFinancialProfile(clientId: string, loanIds?: string[], period?: Period): Promise<ClientFinancialProfile> {
  return buildClientFinancialProfile(await fetchClientProfileData(clientId), loanIds, period);
}
