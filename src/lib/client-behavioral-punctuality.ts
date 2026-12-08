/**
 * Avaliação comportamental EXCLUSIVA do Perfil Financeiro, somente em memória.
 * Função pura: não consulta nem escreve dados; não usa paid_amount, paid_at,
 * remaining_balance ou affected_installments para redistribuir parcelas reais.
 *
 * O chamador deve fornecer provas de calendário/valores e cobertura integral
 * dos recebimentos desde o início do contrato. O carregamento atual do Perfil
 * NÃO contém essas provas: ausência de auditoria não prova calendário original.
 * Importações com valores sem data e descontos sem reconstrução documental
 * bloqueiam o contrato; uma primeira data de evento não prova completude.
 */
import { profileEventsAt } from "@/lib/profile-event-time";

export type BehavioralConfidence = "completo" | "parcial" | "indisponivel";
export interface BehavioralContract {
  id: string;
  clientId: string;
  cycleId?: string;
  startsOn: string;
  /** Provas explícitas; nunca inferir da existência do primeiro evento. */
  receiptsComplete: boolean;
  scheduleComplete: boolean;
  /** Pré-pagamentos importados sem datas NÃO podem virar antecipação. */
  undatedPrepaid?: unknown;
  /** Descontos/alterações de valor ainda sem reconstrução histórica comprovada. */
  unresolvedDiscounts?: boolean;
  /** Encerramento comprovado, não o status atual do contrato. */
  ended?: {
    date: string;
    reason: "renovacao" | "renegociacao" | "cancelamento";
    reversed_at?: string | null;
  };
}
export interface BehavioralObligation {
  id: string;
  contractId: string;
  dueDate: string;
  amount: unknown;
  dateEvidence: "original" | "audit" | "unproven";
  amountProven: boolean;
  isPenalty?: boolean;
  /** Frozen pre-zero debt stays financially pending, without behavioral penalty. */
  excludeFromEvaluation?: boolean;
  /** Only a proven advance frozen at activation; never undated imported receipts. */
  initialCovered?: unknown;
}
export interface BehavioralEvent {
  id: string;
  client_id: string | null;
  loan_id: string | null;
  event_type: string;
  origin?: string | null;
  cash_date: string;
  created_at?: string | null;
  reversed_at?: string | null;
  amount_in: unknown;
  metadata?: Record<string, unknown> | null;
}
export interface BehavioralInput {
  clientId: string;
  /** Data local atual explícita: nenhuma dependência do relógio dentro da função. */
  today: string;
  /** Final inclusivo histórico; hoje permanece aberto e nunca entra no percentual. */
  asOf?: string;
  fromDate?: string;
  cycleId?: string;
  contracts: readonly BehavioralContract[];
  obligations: readonly BehavioralObligation[];
  events: readonly BehavioralEvent[];
}
export interface BehavioralAssessment {
  obligationId: string;
  contractId: string;
  dueDate: string;
  confidence: "completo" | "indisponivel";
  state: "cumprida_no_prazo" | "parcial_no_vencimento" | "nao_cumprida" | "nao_encerrada" | "indisponivel";
  amount: number | null;
  coveredAtDue: number | null;
  missingAtDue: number | null;
  anticipated: number | null;
  recoveredLater: number | null;
  /** Falta simulada para cumprimento, NÃO saldo financeiro nem saldo devedor. */
  remainingSimulated: number | null;
  recoveredOn: string | null;
  notes: string[];
}
export interface BehavioralPunctuality {
  /** Missing calendar/coverage cannot masquerade as waiting for the first due date. */
  coverageUnknown?: boolean;
  confidence: BehavioralConfidence;
  punctuality: number | null;
  evaluatedClosed: number;
  onTime: number;
  partialAtDue: number;
  missedAtDue: number;
  unknownClosed: number;
  assessments: BehavioralAssessment[];
  /** Cada centavo aparece uma única vez; valores são somente simulação. */
  allocations: { eventId: string; obligationId: string; date: string; amount: number }[];
  notes: string[];
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function cents(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  const n = Number(value), rounded = Math.round(n * 100);
  return Number.isFinite(n) && n >= 0 && Number.isSafeInteger(rounded) && Math.abs(n * 100 - rounded) < 0.00001 ? rounded : null;
}
const reais = (value: number) => value / 100;

export function computeBehavioralPunctuality(input: BehavioralInput): BehavioralPunctuality {
  const result: BehavioralPunctuality = {
    confidence: "indisponivel", punctuality: null, evaluatedClosed: 0, onTime: 0,
    partialAtDue: 0, missedAtDue: 0, unknownClosed: 0, assessments: [], allocations: [], notes: [],
  };
  const end = input.asOf ?? input.today;
  if (!validDay(input.today) || !validDay(end) || (input.fromDate && (!validDay(input.fromDate) || input.fromDate > end))) {
    result.notes.push("Datas inválidas: avaliação indisponível.");
    return result;
  }
  const cut = end < input.today ? end : input.today;
  const historical = end < input.today;
  const contracts = input.contracts.filter(c => c.clientId === input.clientId && (!input.cycleId || c.cycleId === input.cycleId));
  const unlinked = input.events.some(e => e.client_id === input.clientId && !e.loan_id && e.event_type === "pagamento"
    && (!validDay(e.cash_date) || e.cash_date <= cut) && (!e.reversed_at || (historical && e.reversed_at.slice(0, 10) > cut)));

  for (const contract of contracts) {
    if (validDay(contract.startsOn) && contract.startsOn > cut) continue;
    const notes: string[] = [];
    if (contracts.filter(c => c.id === contract.id).length > 1) {
      if (result.assessments.some(a => a.contractId === contract.id)) continue;
      notes.push("Contrato duplicado: vínculo ambíguo.");
    }
    if (!validDay(contract.startsOn)) notes.push("Início do contrato não comprovado.");
    if (!contract.receiptsComplete) notes.push("Histórico de recebimentos incompleto ou sem cobertura comprovada.");
    if (!contract.scheduleComplete) notes.push("Calendário original completo não comprovado.");
    if (contract.undatedPrepaid !== undefined && (cents(contract.undatedPrepaid) === null || cents(contract.undatedPrepaid) !== 0))
      notes.push("Valores anteriores à importação sem data podem afetar atrasos e antecipações.");
    if (contract.unresolvedDiscounts) notes.push("Descontos ou valores históricos sem reconstrução comprovada.");
    if (unlinked) notes.push("Pagamento sem contrato vinculado impede comprovar a cobertura.");
    const ending = contract.ended;
    if (ending && (!validDay(ending.date) || (ending.reversed_at && !validDay(ending.reversed_at.slice(0, 10)))))
      notes.push("Data de encerramento ou estorno não comprovada.");
    const closedOn = ending && ending.date <= cut && (!ending.reversed_at || (historical && ending.reversed_at.slice(0, 10) > cut)) ? ending.date : null;
    const obligations = input.obligations.filter(o => o.contractId === contract.id && !o.isPenalty)
      .filter(o => !closedOn || !validDay(o.dueDate) || o.dueDate <= closedOn)
      .slice().sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
    if (!obligations.length) {
      if (notes.length) result.coverageUnknown = true;
      result.notes.push(...notes, "Sem vencimentos comprováveis neste contrato."); continue;
    }
    if (new Set(obligations.map(o => o.id)).size !== obligations.length) notes.push("Vencimentos duplicados: calendário ambíguo.");
    if (obligations.some(o => !validDay(o.dueDate) || (o.dueDate < contract.startsOn && !o.excludeFromEvaluation) || o.dateEvidence === "unproven" || !o.amountProven || cents(o.amount) === null
      || (o.initialCovered !== undefined && (cents(o.initialCovered) === null || (cents(o.initialCovered) ?? 0) > (cents(o.amount) ?? 0)))))
      notes.push("Datas originais ou valores dos vencimentos não comprovados.");
    const raw = input.events.filter(e => e.client_id === input.clientId && (e.loan_id === contract.id
      || ((e.event_type === "renovacao" || e.event_type === "renegociacao") && e.metadata?.old_loan_id === contract.id)));
    if (raw.some(e => (e.event_type === "pagamento" || e.event_type === "renovacao" || e.event_type === "renegociacao")
      && (!validDay(e.cash_date) || (e.reversed_at && !validDay(e.reversed_at.slice(0, 10))))))
      notes.push("Data financeira ou data de estorno inválida.");
    const events = profileEventsAt(raw, historical ? cut : undefined).filter(e => e.cash_date <= cut);
    const receipts: { id: string; date: string; amount: number }[] = [];
    const identities = new Map<string, string>();
    const operations = new Map<string, string>();
    for (const e of events) {
      if (e.event_type !== "pagamento") continue; // multas, absorção e descontos não são dinheiro regular
      const signature = JSON.stringify(e);
      if (identities.has(e.id)) {
        if (identities.get(e.id) !== signature) notes.push("Eventos com mesmo identificador e conteúdo divergente.");
        continue;
      }
      identities.set(e.id, signature);
      const op = e.metadata?.operation_id;
      if (typeof op === "string") {
        if (operations.has(op)) { notes.push("Operação regular duplicada: recebimento ambíguo."); continue; }
        operations.set(op, e.id);
      }
      let amount = cents(e.amount_in);
      if (e.origin === "renovacao" || e.origin === "renegociacao") {
        // amount_in antigo pode incluir saldo absorvido. Exigir dinheiro explicitamente separado.
        const linked = input.events.filter(r => r.client_id === input.clientId && r.event_type === "renovacao"
          && (r.id === e.metadata?.renewal_event_id || r.metadata?.old_loan_id === contract.id)
          && r.cash_date === e.cash_date);
        const validLinked = profileEventsAt(linked, historical ? cut : undefined).filter(r => validDay(r.cash_date)
          && (!r.reversed_at || validDay(r.reversed_at.slice(0, 10))));
        const explicit = e.metadata?.renew_paid_amount ?? e.metadata?.client_paid_amount
          ?? (validLinked.length === 1 ? validLinked[0].metadata?.renew_paid_amount : undefined);
        amount = cents(explicit);
      }
      if (amount === null || e.cash_date < contract.startsOn || (closedOn && e.cash_date > closedOn)) {
        notes.push("Recebimento sem valor em dinheiro ou vínculo temporal comprovado.");
        continue;
      }
      receipts.push({ id: e.id, date: e.cash_date, amount });
    }
    // Não somar um registro auxiliar de renovação ao evento de pagamento. Sem par,
    // um recebimento auxiliar positivo indica lacuna, não um segundo recebimento.
    for (const e of events.filter(e => e.event_type === "renovacao" || e.event_type === "renegociacao")) {
      const cash = cents(e.metadata?.renew_paid_amount ?? e.metadata?.client_paid_amount);
      if (cash !== null && cash > 0 && !events.some(p => p.event_type === "pagamento" && p.cash_date === e.cash_date
        && (p.metadata?.renewal_event_id === e.id || p.origin === e.event_type))) notes.push("Operação com dinheiro recebido sem pagamento vinculado comprovado.");
    }
    const total = obligations.reduce((sum, o) => sum + (cents(o.amount) ?? 0), 0);
    const receiptTotal = receipts.reduce((sum, r) => sum + r.amount, 0);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(receiptTotal)) notes.push("Valores excedem a precisão segura em centavos.");
    if (notes.length) {
      result.notes.push(...notes);
      for (const o of obligations) {
        if (o.excludeFromEvaluation) continue;
        if (validDay(o.dueDate) && input.fromDate && o.dueDate < input.fromDate) continue;
        if (validDay(o.dueDate) && o.dueDate > cut) continue;
        const closed = validDay(o.dueDate) && o.dueDate < input.today && o.dueDate <= cut;
        if (closed) result.unknownClosed++;
        result.assessments.push({ obligationId: o.id, contractId: contract.id, dueDate: o.dueDate,
          confidence: "indisponivel", state: "indisponivel", amount: null, coveredAtDue: null,
          missingAtDue: null, anticipated: null, recoveredLater: null, remainingSimulated: null, recoveredOn: null, notes: [...new Set(notes)] });
      }
      continue;
    }
    const balances = new Map(obligations.map(o => [o.id, (cents(o.amount) ?? 0) - (cents(o.initialCovered ?? 0) ?? 0)]));
    const allocations: BehavioralPunctuality["allocations"] = [];
    for (const receipt of receipts.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
      let rest = receipt.amount;
      const order = [
        ...obligations.filter(o => o.dueDate === receipt.date),
        ...obligations.filter(o => o.dueDate < receipt.date),
        ...obligations.filter(o => o.dueDate > receipt.date),
      ];
      for (const o of order) {
        const applied = Math.min(rest, balances.get(o.id) ?? 0);
        if (applied <= 0) continue;
        balances.set(o.id, (balances.get(o.id) ?? 0) - applied);
        rest -= applied;
        allocations.push({ eventId: receipt.id, obligationId: o.id, date: receipt.date, amount: reais(applied) });
      }
      if (rest > 0) result.notes.push("Excedente sem vencimento comprovado não foi atribuído.");
    }
    result.allocations.push(...allocations);
    for (const o of obligations) {
      if (o.excludeFromEvaluation) continue;
      if (input.fromDate && o.dueDate < input.fromDate) continue;
      const parts = allocations.filter(a => a.obligationId === o.id);
      const amount = cents(o.amount) ?? 0;
      const initial = cents(o.initialCovered ?? 0) ?? 0;
      const covered = initial + parts.filter(a => a.date <= o.dueDate).reduce((s, a) => s + (cents(a.amount) ?? 0), 0);
      // Fully met obligations (on time or anticipated) count immediately; future ones only in the current view.
      const met = amount > 0 && covered >= amount;
      if (o.dueDate > cut && (!met || historical || input.fromDate)) continue;
      const anticipated = initial + parts.filter(a => a.date < o.dueDate).reduce((s, a) => s + (cents(a.amount) ?? 0), 0);
      const later = parts.filter(a => a.date > o.dueDate).reduce((s, a) => s + (cents(a.amount) ?? 0), 0);
      const closed = o.dueDate < input.today;
      // Missing or incomplete payment is only penalized after the due date has ended.
      const state = met ? "cumprida_no_prazo" : !closed ? "nao_encerrada" : covered > 0 ? "parcial_no_vencimento" : "nao_cumprida";
      if ((closed || met) && amount > 0) {
        result.evaluatedClosed++;
        if (state === "cumprida_no_prazo") result.onTime++;
        else if (state === "parcial_no_vencimento") result.partialAtDue++;
        else result.missedAtDue++;
      }
      result.assessments.push({ obligationId: o.id, contractId: contract.id, dueDate: o.dueDate, confidence: "completo", state,
        amount: reais(amount), coveredAtDue: reais(covered), missingAtDue: reais(amount - covered), anticipated: reais(anticipated),
        recoveredLater: reais(later), remainingSimulated: reais(balances.get(o.id) ?? 0),
        recoveredOn: covered < amount && (balances.get(o.id) ?? 0) === 0 ? parts.at(-1)?.date ?? null : null, notes: [] });
    }
  }
  result.notes = [...new Set(result.notes)];
  result.confidence = result.evaluatedClosed === 0 ? "indisponivel" : result.notes.length || result.unknownClosed ? "parcial" : "completo";
  result.punctuality = result.evaluatedClosed ? Math.round(result.onTime * 10000 / result.evaluatedClosed) / 100 : null;
  if (result.confidence === "parcial") result.notes.push("Percentual restrito aos vencimentos encerrados avaliáveis; não representa o histórico completo.");
  return result;
}