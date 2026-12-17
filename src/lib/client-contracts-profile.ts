/**
 * Perfil Financeiro — aba Contratos. SOMENTE LEITURA.
 *
 * - Ciclo = contrato original (sem antecessor) + sucessores encadeados por
 *   renewed_from_loan_id ou loan_renegotiations.
 * - Renegociação = contrato presente em loan_renegotiations.new_loan_id;
 *   renovação = demais sucessores.
 * - Dinheiro liberado / valor pago seguem as mesmas fontes do perfil
 *   financeiro (released_to_client, amount_out, renew_paid_amount,
 *   client_paid_amount). Saldo absorvido = principal − liberado e nunca é
 *   capital novo nem recebimento. Sem fonte, o campo fica null (incompleto).
 * - Contratos cancelados aparecem com a situação, mas não entram nas contagens.
 */
import { fetchClientProfileData, type ClientProfileData } from "@/lib/client-profile-data";
import { toCents, buildClientFinancialProfile, type Indicator } from "@/lib/client-financial-profile";
import { prepareProfileZero, trackedProfileData, zeroCash, zeroCents, zeroDay, zeroInitialState } from "./client-profile-zero";
import { profileEventsAt } from "./profile-event-time";

export interface CLoan {
  id: string; client_id: string; amount: unknown; total_amount: unknown; status: string;
  loan_date?: string | null; created_at: string; renewed_from_loan_id?: string | null;
  is_imported_ongoing?: boolean | null; amount_already_paid?: unknown;
}
export interface CEvent {
  id: string; event_type: string; loan_id?: string | null; amount_out?: unknown;
  reversed_at?: string | null; metadata?: Record<string, unknown> | null;
}
export interface CReneg {
  original_loan_id: string; new_loan_id: string | null; released_to_client: unknown;
  client_paid_amount: unknown; created_at?: string;
}
export type OpKind = "original" | "renovacao" | "renegociacao";
export interface ContractOp {
  loanId: string; kind: OpKind; date: string; status: string;
  contracted: number | null; interest: number | null;
  paid: number | null; absorbed: number | null; released: number | null;
  imported: boolean; notes: string[];
  /** Encerrado por sucessor dentro do ciclo (não é quitação). */
  closedBy: "renovacao" | "renegociacao" | null;
  initial?: boolean;
}
export interface ContractCycle { rootId: string; startDate: string; situation: string; loanIds: string[]; ops: ContractOp[]; stableNumber?: number;
  /** Mesmo cálculo do Resumo, restrito ao ciclo (acumulado). */
  capitalReference?: Indicator }
export interface ContractsProfile {
  relationshipStart: string | null;
  originals: number; active: number; settled: number; renewals: number; renegotiations: number;
  cycles: ContractCycle[];
  notes: string[];
}

const ACTIVE = new Set(["open", "overdue"]);
const c2 = (c: number | null) => (c === null ? null : c / 100);

export function computeContractsProfile(clientId: string, allLoans: CLoan[], allEvents: CEvent[], renegs: CReneg[]): ContractsProfile {
  const loans = allLoans.filter((l) => l.client_id === clientId)
    .sort((a, b) => (a.loan_date ?? a.created_at).localeCompare(b.loan_date ?? b.created_at) || a.created_at.localeCompare(b.created_at));
  const byId = new Map(loans.map((l) => [l.id, l]));
  const events = allEvents.filter((e) => !e.reversed_at);
  const renegByNew = new Map(renegs.filter((r) => r.new_loan_id).map((r) => [r.new_loan_id as string, r]));
  const notes = new Set<string>();

  const parentOf = (l: CLoan) => renegByNew.get(l.id)?.original_loan_id ?? l.renewed_from_loan_id ?? null;
  const rootOf = (l: CLoan): string => {
    let cur = l; const seen = new Set<string>();
    while (true) {
      const p = parentOf(cur);
      if (!p || !byId.has(p) || seen.has(p)) return cur.id;
      seen.add(cur.id); cur = byId.get(p)!;
    }
  };

  const ops: ContractOp[] = loans.map((l) => {
    const n: string[] = [];
    const amount = toCents(l.amount), total = toCents(l.total_amount);
    const interest = amount !== null && total !== null && total >= amount ? total - amount : null;
    if (interest === null) n.push("Juros contratados indisponíveis.");
    const parent = parentOf(l);
    const reneg = renegByNew.get(l.id);
    const kind: OpKind = reneg ? "renegociacao" : parent ? "renovacao" : "original";
    let paid: number | null = null, released: number | null = null, absorbed: number | null = null;
    if (parent && !byId.has(parent)) n.push("Contrato anterior não encontrado.");
    if (kind === "original") {
      released = amount; absorbed = 0;
      if (l.is_imported_ongoing) {
        const pre = toCents(l.amount_already_paid);
        if (pre && pre > 0) n.push(`Importado com R$ ${(pre / 100).toFixed(2).replace(".", ",")} pagos antes da importação.`);
        else n.push("Contrato importado em andamento.");
      }
    } else if (reneg) {
      released = toCents(reneg.released_to_client);
      paid = toCents(reneg.client_paid_amount);
    } else {
      const ev = events.find((e) => e.event_type === "renovacao" && (e.metadata?.new_loan_id === l.id || e.loan_id === l.id));
      if (ev) {
        released = toCents(ev.amount_out);
        paid = ev.metadata?.renew_paid_amount !== undefined ? toCents(ev.metadata.renew_paid_amount) : null;
      }
    }
    if (kind !== "original") {
      if (released === null) n.push("Dinheiro liberado não registrado.");
      if (paid === null) n.push("Valor pago na operação não registrado.");
      absorbed = released !== null && amount !== null ? Math.max(0, amount - released) : null;
      if (absorbed === null) n.push("Saldo absorvido indisponível.");
    }
    if (n.length) notes.add("Algumas operações têm informações incompletas.");
    return { loanId: l.id, kind, date: l.loan_date ?? l.created_at.slice(0, 10), status: l.status,
      contracted: c2(amount), interest: c2(interest), paid: c2(paid), absorbed: c2(absorbed), released: c2(released),
      imported: !!l.is_imported_ongoing, notes: n, closedBy: null };
  });

  ops.forEach((o, i) => {
    const p = parentOf(loans[i]);
    const parentOp = p ? ops.find((x) => x.loanId === p) : undefined;
    if (parentOp && o.kind !== "original" && o.status !== "cancelled") parentOp.closedBy = o.kind;
  });
  const cycles = new Map<string, ContractOp[]>();
  loans.forEach((l, i) => { const r = rootOf(l); if (!cycles.has(r)) cycles.set(r, []); cycles.get(r)!.push(ops[i]); });

  const orphan = renegs.filter((r) => !r.new_loan_id && byId.has(r.original_loan_id)).length;
  if (orphan) notes.add(`${orphan} renegociação(ões) sem novo contrato vinculado.`);

  const counted = ops.filter((o) => o.status !== "cancelled");
  return {
    relationshipStart: loans.length ? ops.reduce((m, o) => (o.date < m ? o.date : m), ops[0].date) : null,
    originals: counted.filter((o) => o.kind === "original").length,
    active: counted.filter((o) => ACTIVE.has(o.status)).length,
    settled: counted.filter((o) => o.status === "paid" && !o.closedBy).length,
    renewals: counted.filter((o) => o.kind === "renovacao").length,
    renegotiations: counted.filter((o) => o.kind === "renegociacao").length + orphan,
    cycles: [...cycles.entries()].map(([rootId, o]) => {
      const live = o.filter((x) => x.status !== "cancelled");
      const last = live[live.length - 1];
      const situation = !last ? "Cancelado" : ACTIVE.has(last.status) ? "Ativo" : last.status === "paid" ? "Quitado" : last.status === "renegotiated" ? "Renegociado sem novo contrato" : last.status;
      return { rootId, startDate: o[0].date, situation, loanIds: o.map((x) => x.loanId), ops: o };
    }).reverse(),
    notes: [...notes],
  };
}


export function buildClientContractsProfile(data: ClientProfileData, loanIds?: string[]): ContractsProfile {
  const initialReference = new Set(data.profileZero?.snapshots
    .filter(s => s.client_id === data.clientId && s.activation_id === data.profileZero?.activation.id)
    .map(s => s.loan_id) ?? []);
  if (data.profileZero) data = trackedProfileData(data);
  const { clientId } = data;
  const loans = data.loans as CLoan[];
  const events = (data.events as CEvent[]).filter((e) => e.event_type === "renovacao");
  const renegs = data.renegotiations as CReneg[];
  const selected = loanIds ? new Set(loanIds) : null;
  const result = computeContractsProfile(clientId,
    selected ? loans.filter(l => selected.has(l.id)) : loans,
    events, selected ? renegs.filter(r => selected.has(r.original_loan_id)) : renegs);
  for (const op of result.cycles.flatMap(c => c.ops)) if (initialReference.has(op.loanId))
    op.notes.push("Contrato inicial do Marco Zero: valor original usado como referência analítica, sem reconstruir renovações anteriores.");
  for (const c of result.cycles) c.capitalReference = buildClientFinancialProfile(data, c.loanIds).capitalReferencia;
  return result;
}

function buildZeroContractsProfile(data: ClientProfileData, loanIds?: string[]): ContractsProfile {
  // Always form roots on the entire tracked universe, before cycle/period filtering.
  const z = prepareProfileZero(data);
  const loans = z.loans.map(l => z.initial.has(l.id) ? { ...l, renewed_from_loan_id: null,
    loan_date: z.activation.financial_date } : l);
  const result = computeContractsProfile(data.clientId, loans, z.events, z.renegotiations);
  const valid = profileEventsAt(z.events);
  result.cycles.forEach((c, index) => {
    c.stableNumber = result.cycles.length - index;
    for (const op of c.ops) {
      const seed = z.initial.get(op.loanId);
      if (seed) {
        const adjusted = zeroInitialState(seed, data.events);
        const base = adjusted.base;
        op.initial = true;
        const principal = zeroCents(base.contractual_principal);
        op.contracted = principal === null ? null : principal / 100;
        const interest = zeroCents(base.contracted_interest);
        op.interest = interest === null ? null : interest / 100;
        const cash = zeroCents(base.regular_cash_received);
        const receipts = valid.filter(e => e.loan_id === op.loanId && e.event_type === "pagamento").map(e => zeroCash(e, valid));
        op.paid = cash === null || receipts.some(v => v === null) ? null : (cash + receipts.reduce<number>((sum, v) => sum + (v ?? 0), 0)) / 100;
        op.released = null; op.absorbed = null;
        op.notes = ["Condição inicial acompanhada; não é nova liberação na ativação.", ...adjusted.notes, ...(seed.evidence_notes ?? [])];
      } else if (op.kind === "original") {
        const payments = valid.filter(e => e.loan_id === op.loanId && e.event_type === "pagamento");
        const amounts = payments.map(e => zeroCash(e, valid));
        op.paid = amounts.some(v => v === null) ? null : amounts.reduce<number>((s, v) => s + (v ?? 0), 0) / 100;
        if (op.imported) {
          op.released = null;
          op.notes.push("Importação posterior não comprova dinheiro novo liberado nem pagamentos anteriores.");
        }
      }
    }
  });
  const selected = loanIds ? new Set(loanIds) : null;
  if (selected) result.cycles = result.cycles.map(c => ({ ...c, ops: c.ops.filter(o => selected.has(o.loanId)) })).filter(c => c.ops.length);
  const ops = result.cycles.flatMap(c => c.ops).filter(o => o.status !== "cancelled");
  result.originals = ops.filter(o => o.kind === "original").length;
  result.active = ops.filter(o => ACTIVE.has(o.status)).length;
  result.settled = ops.filter(o => o.status === "paid" && !o.closedBy).length;
  result.renewals = ops.filter(o => o.kind === "renovacao").length;
  result.renegotiations = ops.filter(o => o.kind === "renegociacao").length;
  result.notes = [...result.notes, ...z.notes];
  result.relationshipStart = result.cycles.length ? result.cycles.reduce((d, c) => c.startDate < d ? c.startDate : d, result.cycles[0].startDate) : null;
  return result;
}

export async function fetchClientContractsProfile(clientId: string, loanIds?: string[]): Promise<ContractsProfile> {
  return buildClientContractsProfile(await fetchClientProfileData(clientId), loanIds);
}

/** Operações (contratos) iniciadas no período; ciclos sem operação no período somem. */
export function filterContractsByPeriod(p: ContractsProfile, period: { from: string; to: string }): ContractsProfile {
  const inP = (d: string) => d >= period.from && d <= period.to;
  const cycles = p.cycles.map((c) => ({ ...c, ops: c.ops.filter((o) => !o.initial && inP(o.date)) })).filter((c) => c.ops.length);
  const ops = cycles.flatMap((c) => c.ops).filter((o) => o.status !== "cancelled");
  return { ...p, cycles,
    originals: ops.filter((o) => o.kind === "original").length,
    active: ops.filter((o) => ACTIVE.has(o.status)).length,
    settled: ops.filter((o) => o.status === "paid" && !o.closedBy).length,
    renewals: ops.filter((o) => o.kind === "renovacao").length,
    renegotiations: ops.filter((o) => o.kind === "renegociacao").length };
}
