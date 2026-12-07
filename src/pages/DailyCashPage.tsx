import { MoneyInput } from "@/components/MoneyInput";
import { reportFinancialError } from "@/lib/cash-guard";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { getCloseOriginLabel } from "@/lib/close-origin";
import { format, differenceInCalendarDays, addDays } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatCurrency,  calculateLoanProgress } from "@/lib/loan-utils";
import { isSunday } from "@/lib/utils";
import { updateCashBalance, createCashMovement, recalculateCashBalanceFromLedger, getCurrentDailyCashScope, applyDailyCashScope } from "@/lib/cash-utils";
import { createDailyEvent, reverseDailyEvent, getDailyEvents, getEventTypeLabel, DailyEvent } from "@/lib/daily-events";
import {
  buildPaidGroupsFromFrozenEvents,
  normalizeSnapshotPaidGroups,
  removePaidGroupByMovement,
  findPaidGroupByMovement,
  collectHandledLoanIds,
  INCOMPLETE_HISTORY_LABEL,
  type PaidGroup,
  type FrozenPaymentEvent,
  type LegacyPaymentMovement,
} from "@/lib/paid-groups";

import { registerPayment, settleLoan, reversePayment, registerRoutePaymentWithPenalty, reverseRoutePaymentWithPenalty } from "@/lib/payment-utils";
import { resolvePenaltyPaymentPlan, parsePenaltyInput, newOperationId, PENALTY_MODE_REQUIRED_MESSAGE, type PenaltyMode } from "@/lib/penalty-payment";
import { logAction } from "@/lib/audit-utils";
import { isCashClosed, getTodayCashDate, assertCashOpen } from "@/lib/cash-lock";
import { useOperationalDate } from "@/hooks/useActiveCash";
import { fetchActiveCash } from "@/lib/active-cash";
import ActiveCashNotice from "@/components/ActiveCashNotice";

import { isInstallmentCollectibleStatus, isLoanActive } from "@/lib/status-constants";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CalendarDays, CheckCircle, XCircle, DollarSign, AlertTriangle,
  Plus, ChevronLeft, ChevronRight, Clock, Lock, LockOpen, MoreVertical, Eye, History, Filter, ChevronDown, RefreshCw, Loader2, Search, CalendarClock, BarChart3
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CardSkeleton, SummarySkeleton } from "@/components/LoadingSkeleton";
import { toast } from "sonner";
import PaymentAmountSelector from "@/components/PaymentAmountSelector";
import { PaymentAmountState, createPaymentAmountState, validatePaymentAmount, resolveObservation } from "@/lib/payment-amount";
import { useConfirm } from "@/hooks/useConfirm";
import { useAuth } from "@/hooks/useAuth";
import { useEffectiveScope } from "@/hooks/useEffectiveScope";


import EmptyState from "@/components/EmptyState";
import DateNavigator from "@/components/DateNavigator";
import NoMovementHint from "@/components/NoMovementHint";
import OpenCashBanner from "@/components/OpenCashBanner";
import { getDailyCollectionSummary, HISTORICAL_UNAVAILABLE_LABEL, type DailyCollectionSummary } from "@/lib/daily-totals";
import UpcomingRemindersSection from "@/components/UpcomingRemindersSection";
import { loadDailyCashSnapshot } from "@/lib/daily-snapshot";
import {
  buildDailyRouteSearchIndex,
  filterRouteSearchIndex,
  groupRouteSearchResults,
  normalizeSearchText,
  type RouteSearchResult,
} from "@/lib/daily-route-search";
import { compareNamesPtBr } from "@/lib/name-sort";

type InstallmentWithLoan = {
  id: string;
  number: number;
  amount: number;
  due_date: string;
  status: string;
  loan_id: string;
  is_penalty: boolean;
  paid_amount: number;
  paid_at: string | null;
  loans: {
    id: string;
    client_id: string;
    amount: number;
    total_amount: number;
    remaining_balance: number;
    installment_count: number;
    payment_type: string;
    clients: { id: string; name: string };
  };
};

// ===== Safe accessors for InstallmentWithLoan (defensive against null loans/clients) =====
function getInstLoan(inst: any): any | null {
  return inst && inst.loans ? inst.loans : null;
}
function getInstClientName(inst: any): string {
  const loan = getInstLoan(inst);
  return loan?.clients?.name || "Cliente removido";
}
function getInstClientId(inst: any): string | null {
  const loan = getInstLoan(inst);
  return loan?.client_id ?? loan?.clients?.id ?? null;
}
function isValidRouteInstallment(inst: any): boolean {
  return !!(inst && inst.loan_id && getInstLoan(inst) && getInstClientId(inst));
}
const ROUTE_SCROLL_KEY = "upcred:route-scroll";

function canActOnRouteInstallment(inst: any): boolean {
  return isValidRouteInstallment(inst)
    && isInstallmentCollectibleStatus(inst.status)
    && Number(getInstLoan(inst)?.remaining_balance ?? 0) > 0.01;
}

/**
 * Valor que falta para completar a parcela exibida no card da Rota.
 *
 * Fonte: campos numéricos da própria parcela (amount e paid_amount), lidos da
 * mesma consulta que monta a lista. Retorna 0 — linha oculta — quando nada foi
 * pago ainda, quando a parcela está completa ou quando os dados são inválidos.
 * Nunca ultrapassa o saldo restante do empréstimo.
 */
export function installmentMissingAmount(inst: {
  amount: unknown;
  paid_amount: unknown;
  loan_remaining_balance?: unknown;
}): number {
  const amount = toMoney(inst?.amount);
  const paid = toMoney(inst?.paid_amount);
  if (amount === null || paid === null) return 0;
  const amountCents = Math.round(amount * 100);
  const paidCents = Math.round(paid * 100);
  if (!Number.isFinite(amountCents) || !Number.isFinite(paidCents) || paidCents <= 0) return 0;
  let missingCents = amountCents - paidCents;
  const loanRemaining = toMoney(inst?.loan_remaining_balance ?? null);
  if (loanRemaining !== null) missingCents = Math.min(missingCents, Math.round(loanRemaining * 100));
  return missingCents >= 1 ? missingCents / 100 : 0;
}

export const PENALTY_PAGE_SIZE = 1000;

/**
 * Busca todas as páginas de uma consulta com ordenação estável. Qualquer erro
 * interrompe a busca inteira (nunca devolve resultado parcial como completo).
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = PENALTY_PAGE_SIZE,
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw error;
    const rows = data || [];
    all.push(...rows);
    if (rows.length < pageSize) return all;
  }
}

const safeKey = (...parts: unknown[]) => parts.map(p => String(p ?? "null")).join("-");

function parseLocalNoonDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value.includes("T") ? value : `${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatRouteDate(value: string | null | undefined, pattern = "dd/MM"): string {
  const date = parseLocalNoonDate(value);
  if (!date) return "Sem data";
  try {
    return format(date, pattern);
  } catch {
    return "Sem data";
  }
}


type NotPaidMark = {
  id: string;
  mark_date: string;
  installment_id: string;
  loan_id: string;
  client_id: string;
  observation: string | null;
  created_at: string;
};

type DailyEventRow = {
  id: string;
  cash_date: string;
  event_type: string;
  client_id: string | null;
  loan_id: string | null;
  installment_id: string | null;
  amount_in: number;
  amount_out: number;
  observation: string | null;
  /** Valores congelados no momento da ação — única fonte de valores do card. */
  metadata?: Record<string, any> | null;
};

type NewLoanInfo = {
  id: string;
  amount: number;
  total_amount: number;
  remaining_balance: number;
  status: string;
  installment_count: number;
  payment_type: string;
  loan_date: string;
  renewed_from_loan_id: string | null;
  clients: { id: string; name: string };
};

export type RenewalCardValues = {
  paid: number;
  faltava: number;
  newAmount: number;
  released: number;
  absorbed: number;
};

/** Aceita apenas números finitos e não negativos; qualquer outra coisa vira null. */
function toMoney(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Evento de renovação mínimo necessário para montar o card. */
export type RenewalCardSource = {
  amount_out?: number | string | null;
  metadata?: Record<string, any> | null;
  /** Texto descritivo do evento — nunca é lido como valor. */
  observation?: string | null;
};

/**
 * Valores exibidos no card "Renovações do Dia".
 *
 * Fonte EXCLUSIVA: campos numéricos de daily_event.metadata. O texto de
 * "observation" é apenas descrição legível (ex.: "Pago: R$ 325.00") e nunca é
 * lido como valor — reinterpretar "325.00" como número brasileiro viraria 32500.
 */
export function buildRenewalCardValues(
  renewEvt: RenewalCardSource | null | undefined,
  loan: { amount: number | string },
): RenewalCardValues {
  const md = (renewEvt?.metadata ?? {}) as Record<string, unknown>;
  return {
    paid: toMoney(md.renew_paid_amount) ?? 0,
    faltava: toMoney(md.old_remaining_before) ?? 0,
    newAmount: toMoney(loan.amount) ?? 0,
    released:
      toMoney(md.renew_additional_cash) ??
      toMoney(md.released_amount) ??
      toMoney(renewEvt?.amount_out) ??
      toMoney(loan.amount) ??
      0,
    absorbed: toMoney(md.renew_absorbed_amount) ?? 0,
  };
}

type QueryResult<T> = Promise<{ data: T[] | null; error?: { message?: string } | null }>;

type CashMovementPaymentRow = {
  id: string;
  loan_id: string | null;
  client_id?: string | null;
  amount: number;
  created_at: string;
  cash_date?: string | null;
  worker_id?: string | null;
  admin_id?: string | null;
  daily_event_id?: string | null;
};


type PenaltyMovementRow = { amount: number };

type DailyCashPayload = {
  cash_date: string;
  status: string;
  total_received: number;
  total_penalty_received: number;
  total_not_paid_count: number;
  total_items_treated: number;
  closed_at: string;
};

type RouteInstallmentRow = {
  id: string;
  number: number;
  amount: number;
  due_date: string;
  status: string;
  loan_id: string;
  is_penalty: boolean;
  paid_amount: number;
  paid_at: string | null;
  loan_client_id: string;
  loan_amount: number;
  loan_total_amount: number;
  loan_remaining_balance: number;
  loan_installment_count: number;
  loan_payment_type: string;
  client_id: string;
  client_name: string;
};

type RouteRpcClient = {
  rpc: (
    fn: "get_route_installments",
    args: { p_cash_date: string }
  ) => Promise<{ data: RouteInstallmentRow[] | null; error: { message?: string } | null }>;
};

const mapRouteInstallment = (row: RouteInstallmentRow): InstallmentWithLoan => ({
  id: row.id,
  number: row.number,
  amount: row.amount,
  due_date: row.due_date,
  status: row.status,
  loan_id: row.loan_id,
  is_penalty: row.is_penalty,
  paid_amount: row.paid_amount,
  paid_at: row.paid_at,
  loans: {
    id: row.loan_id,
    client_id: row.loan_client_id,
    amount: row.loan_amount,
    total_amount: row.loan_total_amount,
    remaining_balance: row.loan_remaining_balance,
    installment_count: row.loan_installment_count,
    payment_type: row.loan_payment_type,
    clients: { id: row.client_id, name: row.client_name },
  },
});

// Cards "Pagos do Dia": montados apenas a partir do histórico congelado
// (src/lib/paid-groups.ts). Nunca do estado atual do empréstimo.


type PendingFilter = "all" | "overdue" | "today";

const NOT_PAID_REASONS = [
  "Não encontrado",
  "Sem dinheiro",
  "Prometeu pagar",
  "Recusou pagar",
  "Outro",
] as const;

function composeNotPaidObservation(reason: string, obs: string): string {
  const r = (reason || "").trim();
  const o = (obs || "").trim();
  if (r && o) return `[${r}] ${o}`;
  if (r) return `[${r}]`;
  return o;
}

export default function DailyCashPage() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { isAdmin, isSuperAdmin } = useAuth();
  // Escopo efetivo: quando um trabalhador é visualizado por admin/super admin,
  // TODAS as consultas desta tela usam o worker_id dele.
  const { effectiveWorkerId, effectiveAdminId, viewingAsWorker, readOnly } = useEffectiveScope();
  const scopeArg = useMemo(
    () => ({ workerId: effectiveWorkerId, adminId: effectiveAdminId }),
    [effectiveWorkerId, effectiveAdminId],
  );
  /** Aplica worker_id/admin_id efetivos em qualquer query desta tela. */
  const scopeRows = useCallback((q: any) => {
    let out = q;
    // Escopo: aplicar AMBOS quando disponíveis (nunca worker OU admin).
    if (effectiveWorkerId) out = out.eq("worker_id", effectiveWorkerId);
    if (effectiveAdminId) out = out.eq("admin_id", effectiveAdminId);
    return out;

  }, [effectiveWorkerId, effectiveAdminId]);
  const [searchParams, setSearchParams] = useSearchParams();
  const dateParam = searchParams.get("date");
  // Data operacional compartilhada com o Caixa do Dia: respeita ?date=,
  // senão espera o caixa ativo e usa a data dele (mesmo antiga).
  const {
    date: operationalDate,
    ready: dateReady,
    setDate: setOperationalDate,
    activeCashDate,
    refreshActiveCash,
    backToActiveCash,
    viewingOtherDate,
    scope: activeCashScope,
  } = useOperationalDate();
  const today = getTodayCashDate();
  const selectedDate = operationalDate ?? today;


  const initialFilter = searchParams.get("routeFilter");
  const [pendingFilter, setPendingFilter] = useState<PendingFilter>(
    initialFilter === "today" || initialFilter === "overdue" ? initialFilter : "all",
  );
  const [pendingInstallments, setPendingInstallments] = useState<InstallmentWithLoan[]>([]);
  // Origem do fechamento do dia (manual ou automático pelo servidor).
  const [closeOrigin, setCloseOrigin] = useState<string | null>(null);
  // Versão do snapshot carregado (null = dia não fechado ou sem histórico).
  const [snapshotVersion, setSnapshotVersion] = useState<number | null>(null);

  const [paidGroups, setPaidGroups] = useState<PaidGroup[]>([]);
  const [notPaidMarks, setNotPaidMarks] = useState<(NotPaidMark & { installment?: InstallmentWithLoan })[]>([]);
  const [newLoans, setNewLoans] = useState<NewLoanInfo[]>([]);
  const [renewalEvents, setRenewalEvents] = useState<DailyEventRow[]>([]);
  const [reversedEvents, setReversedEvents] = useState<DailyEvent[]>([]);
  /** Todos os eventos válidos da data (não estornados) — base da busca global. */
  const [dayEvents, setDayEvents] = useState<any[]>([]);
  /** Nomes congelados (snapshot) para dias fechados. */
  const [snapshotClientNames, setSnapshotClientNames] = useState<Record<string, string>>({});

  const [pendingPenalties, setPendingPenalties] = useState<Array<{ id: string; amount: number; loan_id: string; clientName: string; clientId: string; created_at: string }>>([]);
  const [rescheduledInstIds, setRescheduledInstIds] = useState<Set<string>>(new Set());
  const [totalPenaltyPaidToday, setTotalPenaltyPaidToday] = useState(0);
  const [clientSearch, setClientSearch] = useState(() => searchParams.get("routeSearch") ?? "");
  const [loading, setLoading] = useState(true);
  // Restaura a rolagem ao voltar do Perfil financeiro aberto pela Rota.
  useEffect(() => {
    if (loading) return;
    const saved = sessionStorage.getItem(ROUTE_SCROLL_KEY);
    if (saved === null) return;
    sessionStorage.removeItem(ROUTE_SCROLL_KEY);
    const y = Number(saved);
    if (Number.isFinite(y)) requestAnimationFrame(() => {
      window.scrollTo(0, y);
      const main = document.querySelector("main");
      if (main) main.scrollTop = y;
    });
  }, [loading]);
  const [dailyCashStatus, setDailyCashStatus] = useState<string>("open");

  const [payDialogId, setPayDialogId] = useState<string | null>(null);
  const [payState, setPayState] = useState<PaymentAmountState>(createPaymentAmountState());
  const [payPenaltyAmount, setPayPenaltyAmount] = useState("");
  const [payPenaltyMode, setPayPenaltyMode] = useState<PenaltyMode | null>(null);
  const payLockRef = useRef(false);
  const payOpRef = useRef<{ sig: string; id: string } | null>(null);
  const [payDate, setPayDate] = useState(selectedDate);
  const [notPaidDialogId, setNotPaidDialogId] = useState<string | null>(null);
  const [notPaidObs, setNotPaidObs] = useState("");
  const [showNotPaidObs, setShowNotPaidObs] = useState(false);
  const [notPaidReason, setNotPaidReason] = useState<string>("Não encontrado");
  const [selectedInstallmentIds, setSelectedInstallmentIds] = useState<Set<string>>(new Set());
  const [batchNotPaidDialogOpen, setBatchNotPaidDialogOpen] = useState(false);
  const [batchPayDialogOpen, setBatchPayDialogOpen] = useState(false);
  const [batchPaying, setBatchPaying] = useState(false);
  const batchPayLockRef = useRef(false);
  const [batchNotPaidObs, setBatchNotPaidObs] = useState("");
  const [showBatchNotPaidObs, setShowBatchNotPaidObs] = useState(false);
  const [batchNotPaidReason, setBatchNotPaidReason] = useState<string>("Não encontrado");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [quitarDialogId, setQuitarDialogId] = useState<string | null>(null);
  const [quitarDate, setQuitarDate] = useState(selectedDate);
  const localActionedLoanIds = useRef<Set<string>>(new Set());
  const fetchSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const [reopenRequestDialogOpen, setReopenRequestDialogOpen] = useState(false);
  const [reopenRequestReason, setReopenRequestReason] = useState("");
  const [isSubmittingReopenRequest, setIsSubmittingReopenRequest] = useState(false);
  const [openingBalance, setOpeningBalance] = useState(0);
  const [manualInToday, setManualInToday] = useState(0);
  const [manualOutToday, setManualOutToday] = useState(0);
  
  const [dailySummary, setDailySummary] = useState<DailyCollectionSummary>({ expectedToReceiveToday: 0, receivedToday: 0, receivedFromExpected: 0, pendingToReceiveToday: 0, overdueAmount: 0, cashExpectedForClosing: 0, reversedToday: 0, hasError: false, historicalIncomplete: false });
  const [summaryLoading, setSummaryLoading] = useState(true);
  // O resumo é carregado dentro de fetchData (atualização atômica após qualquer ação).




  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      fetchSeqRef.current += 1;
    };
  }, []);

  useEffect(() => { setPayDate(selectedDate); setQuitarDate(selectedDate); localActionedLoanIds.current = new Set(); }, [selectedDate]);

  const handleDateChange = (newDate: string) => {
    setOperationalDate(newDate);
  };


  const changeDate = (offset: number) => {
    const d = new Date(selectedDate + "T12:00:00");
    const newDate = format(addDays(d, offset), "yyyy-MM-dd");
    handleDateChange(newDate);
  };

  const isNotStarted = dailyCashStatus === "sem_caixa";
  // readOnly = admin/super admin visualizando um trabalhador: nada pode ser registrado.
  // viewingOtherDate = consultando data diferente do caixa aberto: ações bloqueadas.
  const isClosed = dailyCashStatus === "closed" || isNotStarted || readOnly || viewingOtherDate;
  const isReallyClosed = dailyCashStatus === "closed";
  const actionsBlockedTitle = readOnly
    ? "Modo visualização: ações bloqueadas"
    : viewingOtherDate
    ? `Caixa aberto é de outra data (${activeCashDate})`
    : isNotStarted
    ? "Abra o caixa para registrar"
    : isReallyClosed
    ? "Caixa fechado: somente visualização"
    : "";


  const getOverdueDays = useCallback((inst: InstallmentWithLoan) => {
    const due = parseLocalNoonDate(inst.due_date);
    const sel = parseLocalNoonDate(selectedDate);
    if (!due || !sel) return 0;
    // Vencimento igual ou futuro em relação à data selecionada: em dia (verde).
    if (sel <= due) return 0;
    if (getInstLoan(inst)?.payment_type === "daily") {
      // Conta os dias úteis (sem domingos) entre o vencimento e a data selecionada.
      let count = 0;
      const cur = new Date(due);
      cur.setDate(cur.getDate() + 1);
      while (cur <= sel) {
        if (cur.getDay() !== 0) count++;
        cur.setDate(cur.getDate() + 1);
      }
      return count;
    }
    return differenceInCalendarDays(sel, due);
  }, [selectedDate]);


  const { overdueItems, todayItems } = useMemo(() => {
    const overdue: InstallmentWithLoan[] = [];
    const todayList: InstallmentWithLoan[] = [];
    for (const inst of pendingInstallments) {
      if (getOverdueDays(inst) > 0) overdue.push(inst);
      else todayList.push(inst);
    }
    const byClient = (a: InstallmentWithLoan, b: InstallmentWithLoan) =>
      compareNamesPtBr(getInstClientName(a), getInstClientName(b));
    todayList.sort(byClient);
    overdue.sort(byClient);
    return { overdueItems: overdue, todayItems: todayList };
  }, [pendingInstallments, getOverdueDays]);

  const filteredPending = useMemo(() => {
    const base = pendingFilter === "overdue" ? overdueItems
      : pendingFilter === "today" ? todayItems
      : pendingInstallments;
    const q = normalizeSearchText(clientSearch);
    if (!q) return base;
    return base.filter((i) => normalizeSearchText(getInstClientName(i)).includes(q));
  }, [pendingFilter, overdueItems, todayItems, pendingInstallments, clientSearch]);

  const filteredOverdue = useMemo(() => {
    const q = normalizeSearchText(clientSearch);
    return q ? overdueItems.filter((i) => normalizeSearchText(getInstClientName(i)).includes(q)) : overdueItems;
  }, [overdueItems, clientSearch]);

  const filteredToday = useMemo(() => {
    const q = normalizeSearchText(clientSearch);
    return q ? todayItems.filter((i) => normalizeSearchText(getInstClientName(i)).includes(q)) : todayItems;
  }, [todayItems, clientSearch]);

  /** Índice único de atividades da data (fonte da busca global). */
  const routeSearchIndex = useMemo(
    () =>
      buildDailyRouteSearchIndex({
        cashDate: selectedDate,
        scope: { workerId: effectiveWorkerId, adminId: effectiveAdminId },
        pendingInstallments,
        paidGroups,
        notPaidMarks,
        newLoans,
        renewalEvents,
        events: dayEvents,
        reversedEvents,
        clientNames: snapshotClientNames,
      }),
    [
      selectedDate, effectiveWorkerId, effectiveAdminId, pendingInstallments, paidGroups,
      notPaidMarks, newLoans, renewalEvents, dayEvents, reversedEvents, snapshotClientNames,
    ],
  );

  const searchGroups = useMemo(
    () => groupRouteSearchResults(filterRouteSearchIndex(routeSearchIndex, clientSearch)),
    [routeSearchIndex, clientSearch],
  );
  const isSearching = normalizeSearchText(clientSearch).length > 0;


  const fetchData = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    const requestId = ++fetchSeqRef.current;
    const isStale = () => !isMountedRef.current || requestId !== fetchSeqRef.current;
    if (!isMountedRef.current) return;
    if (!silent) setLoading(true);
    if (silent) setIsRefreshing(true);

    try {
      // Parallel: fetch daily_cash status, daily_events for today, not_paid_marks, new loans
      const [
        { data: dcData },
        eventsData,
        allEventsIncReversed,
        { data: npData },
        { data: newLoanData },
        { data: paidMovementsData },
      ] = await Promise.all([
        applyDailyCashScope(supabase.from("daily_cash").select("*").eq("cash_date", selectedDate), await getCurrentDailyCashScope(scopeArg)).maybeSingle(),
        getDailyEvents(selectedDate, { workerId: effectiveWorkerId, adminId: effectiveAdminId }),
        getDailyEvents(selectedDate, { includeReversed: true, workerId: effectiveWorkerId, adminId: effectiveAdminId }),
        scopeRows(supabase.from("not_paid_marks").select("*").eq("mark_date", selectedDate)),
        scopeRows(supabase.from("loans")
          .select("id, amount, total_amount, remaining_balance, status, installment_count, payment_type, loan_date, renewed_from_loan_id, worker_id, clients:client_id(id, name)")
          .eq("loan_date", selectedDate)) as unknown as QueryResult<NewLoanInfo>,
        scopeRows(supabase.from("cash_movements")
          .select("id, loan_id, client_id, amount, created_at, cash_date, worker_id, admin_id, daily_event_id")
          .eq("cash_date", selectedDate)
          .eq("type", "recebimento_normal")
          .is("reversed_at", null)) as unknown as QueryResult<CashMovementPaymentRow>,
      ]);

      if (isStale()) return;

      const status = dcData && dcData.status !== "cancelled_empty" && dcData.status !== "void"
        ? (dcData.status || "open")
        : "sem_caixa";
      setDailyCashStatus(status);
      setCloseOrigin(status === "closed" ? ((dcData as any)?.close_origin ?? null) : null);


      // Dia FECHADO com snapshot → congelar a Rota exibindo apenas o snapshot.
      // Dados vivos (empréstimos, parcelas, movimentações) NÃO são mais lidos.
      if (status === "closed") {
        try {
          const snap = await loadDailyCashSnapshot(selectedDate, scopeArg);
          if (!isStale() && snap) {
            setOpeningBalance(Number(snap.totals.opening_balance) || 0);
            setManualInToday(Number(snap.totals.manual_in) || 0);
            setManualOutToday(Number(snap.totals.manual_out) || 0);
            setNewLoans((snap.new_loans as any) || []);
            setRenewalEvents((snap.renewal_events as any) || []);
            setReversedEvents((snap.reversed_events as any) || []);
            // Busca de dia fechado: exclusivamente o snapshot.
            setDayEvents(((snap as any).events as any[]) || []);
            setSnapshotClientNames(((snap as any).client_names as Record<string, string>) || {});
            setPaidGroups(normalizeSnapshotPaidGroups((snap.paid_groups as any) || []));
            setNotPaidMarks((snap.not_paid_marks as any) || []);
            setTotalPenaltyPaidToday(Number(snap.totals.penalty_paid_today) || 0);
            // Pendentes congelados (snapshot v2). Snapshots v1 não têm a lista.
            const frozenPending = ((snap as any).pending_installments || []) as any[];
            setPendingInstallments(frozenPending.map((p): InstallmentWithLoan => ({
              id: p.installment_id,
              number: Number(p.installment_number) || 0,
              amount: Number(p.installment_amount) || 0,
              due_date: p.due_date,
              status: "pending",
              loan_id: p.loan_id,
              is_penalty: false,
              paid_amount: Number(p.paid_amount) || 0,
              paid_at: null,
              loans: {
                id: p.loan_id,
                client_id: p.client_id,
                amount: 0,
                total_amount: Number(p.installment_amount) * (Number(p.total_installments) || 0),
                remaining_balance: Number(p.loan_remaining_balance) || 0,
                installment_count: Number(p.total_installments) || 0,
                payment_type: "",
                clients: { id: p.client_id, name: p.client_name || "Cliente" },
              },
            })));
            setSnapshotVersion(Number((snap as any).version) || 1);
            setSelectedInstallmentIds(new Set());

            setPendingPenalties([]);
            setRescheduledInstIds(new Set());
            return; // finally ainda roda (resumo + loading off)
          }
        } catch (e) {
          console.warn("[DailyCashPage] snapshot load failed", e);
        }
      }

      setSnapshotVersion(null);

      const visibleNewLoans = ((newLoanData as NewLoanInfo[]) || []).filter(
        (loan: any) => isLoanActive(loan)
      );
      setNewLoans(visibleNewLoans);
      // Opening balance: from yesterday's closed daily_cash for same scope.
      const dcAny = dcData as any;
      if (dcAny?.opening_balance != null) {
        setOpeningBalance(Number(dcAny.opening_balance) || 0);
      } else {
        try {
          const scope = await getCurrentDailyCashScope(scopeArg);
          const { data: prior } = await applyDailyCashScope(
            supabase.from("daily_cash")
              .select("expected_closing_balance, cash_date")
              .lt("cash_date", selectedDate)
              .eq("status", "closed")
              .order("cash_date", { ascending: false })
              .limit(1),
            scope
          );
          if (isStale()) return;
          const p = (prior || [])[0] as any;
          setOpeningBalance(p ? Number(p.expected_closing_balance) || 0 : 0);
        } catch { if (!isStale()) setOpeningBalance(0); }
      }
      // Manual in/out totals from events (non-reversed)
      let mIn = 0, mOut = 0;
      for (const e of (eventsData || []) as DailyEventRow[]) {
        if (e.event_type === "entrada_manual") mIn += Number(e.amount_in) || 0;
        if (e.event_type === "saida_manual") mOut += Number(e.amount_out) || 0;
      }
      setManualInToday(mIn);
      setManualOutToday(mOut);

      const allEvents = (eventsData || []) as unknown as DailyEventRow[];
      setRenewalEvents(allEvents.filter((e) => e.event_type === "renovacao"));
      setReversedEvents((allEventsIncReversed || []).filter((e) => e.reversed_at !== null));
      // Caixa aberto: guardar TODOS os eventos válidos da data (base da busca).
      setDayEvents((eventsData || []) as any[]);
      setSnapshotClientNames({});
      const npMarks = (npData || []) as unknown as NotPaidMark[];

      // Loans com pagamento/não pagou hoje (anti-reaparecimento na lista de pendentes)
      const paidLoanIds = new Set<string>();
      const npLoanIds = new Set<string>();
      const npInstIds = new Set<string>();

      for (const id of collectHandledLoanIds(allEvents as unknown as FrozenPaymentEvent[], selectedDate)) paidLoanIds.add(id);
      for (const mov of (paidMovementsData || []) as CashMovementPaymentRow[]) {
        if (mov.loan_id) paidLoanIds.add(mov.loan_id);
      }
      for (const m of npMarks) {
        npLoanIds.add(m.loan_id);
        npInstIds.add(m.installment_id);
      }

      // Cards de pagamento: SOMENTE histórico congelado dos daily_events.
      // Nada de saldo/parcelas atuais — pagamentos antigos nunca mudam.
      const paidGroupsList = buildPaidGroupsFromFrozenEvents(
        allEvents as unknown as FrozenPaymentEvent[],
        {
          cashDate: selectedDate,
          scope: { workerId: effectiveWorkerId, adminId: effectiveAdminId },
          legacyMovements: (paidMovementsData || []) as unknown as LegacyPaymentMovement[],
        },
      );
      if (isStale()) return;
      setPaidGroups(paidGroupsList);


      // Penalty payments total today (recebimento_multa)
      const { data: penPayData } = await (scopeRows(supabase
        .from("cash_movements")
        .select("amount")
        .eq("type", "recebimento_multa")
        .eq("cash_date", selectedDate)
        .is("reversed_at", null)) as unknown as QueryResult<PenaltyMovementRow>);
      if (isStale()) return;
      setTotalPenaltyPaidToday((penPayData || []).reduce((s, m) => s + Number(m.amount), 0));

      // Not paid marks enrichment
      const npInstIdArr = [...npInstIds];
      let npInstMap: Record<string, InstallmentWithLoan> = {};
      if (npInstIdArr.length > 0) {
        const { data: npInstData } = await supabase
          .from("installments")
          .select("*, loans(id, client_id, amount, total_amount, remaining_balance, installment_count, payment_type, clients(id, name))")
          .in("id", npInstIdArr);
        const npInsts = (npInstData as unknown as InstallmentWithLoan[]) || [];
        npInstMap = Object.fromEntries(npInsts.map(i => [i.id, i]));
      }
      if (isStale()) return;
      const enrichedNpMarks = npMarks.map(m => ({ ...m, installment: npInstMap[m.installment_id] }));
      setNotPaidMarks(enrichedNpMarks);

      if (status === "closed") {
        setPendingInstallments([]);
        setSelectedInstallmentIds(new Set());
        return;
      }

      // Fetch only the first pending installment per loan up to the selected date.
      // This avoids loading every overdue installment when switching days.
      const { data: routeRows, error: routeError } = await (supabase as unknown as RouteRpcClient)
        .rpc("get_route_installments", { p_cash_date: selectedDate });
      if (isStale()) return;
      if (routeError) {
        console.error("[DailyCashPage] get_route_installments failed:", routeError);
        if (!silent) toast.error("Não foi possível carregar a rota do dia. Tente novamente.");
        setPendingInstallments([]);
        setSelectedInstallmentIds(new Set());
        return;
      }

      // get_route_installments não recebe escopo: filtrar pelo worker_id REAL
      // do empréstimo ANTES de exibir/contabilizar qualquer coisa.
      let scopedRouteRows = (routeRows || []) as RouteInstallmentRow[];
      if (effectiveWorkerId && scopedRouteRows.length > 0) {
        const loanIds = [...new Set(scopedRouteRows.map((r: any) => r.loan_id))];
        const { data: scopeLoans } = await supabase
          .from("loans").select("id, worker_id, admin_id").in("id", loanIds);
        const allowed = new Set(((scopeLoans as any[]) || []).filter((l: any) => {
          if (effectiveWorkerId && l.worker_id !== effectiveWorkerId) return false;
          if (effectiveAdminId && l.admin_id && l.admin_id !== effectiveAdminId) return false;
          return true;
        }).map((l: any) => l.id));
        scopedRouteRows = scopedRouteRows.filter((r: any) => allowed.has(r.loan_id));
      }
      let routeInstallments = scopedRouteRows.map(mapRouteInstallment);
      if (isSunday(selectedDate)) {
        routeInstallments = routeInstallments.filter((i) => getInstLoan(i)?.payment_type !== "daily");
      }
      // ANTI-REAPPEARANCE: remove any loan that already has payment or not-paid event today
      const allCandidates = routeInstallments.filter(
        i => isInstallmentCollectibleStatus(i.status)
          && Number(getInstLoan(i)?.remaining_balance ?? 0) > 0.01
          && !paidLoanIds.has(i.loan_id)
          && !npLoanIds.has(i.loan_id)
          && !localActionedLoanIds.current.has(i.loan_id)
      );

      // Show only the earliest unpaid installment per loan
      const seenLoans = new Set<string>();
      const dedupedPending: InstallmentWithLoan[] = [];
      for (const inst of allCandidates.sort((a, b) => a.number - b.number)) {
        if (!seenLoans.has(inst.loan_id)) {
          seenLoans.add(inst.loan_id);
          dedupedPending.push(inst);
        }
      }
      setPendingInstallments(dedupedPending);
      setSelectedInstallmentIds(new Set());

      // Rescheduled flags for pending installments
      const pendingInstIds = dedupedPending.map((i) => i.id);
      if (pendingInstIds.length > 0) {
        const { data: reschData } = await supabase
          .from("installments")
          .select("id, rescheduled")
          .in("id", pendingInstIds)
          .eq("rescheduled", true);
        if (!isStale()) {
          setRescheduledInstIds(new Set((reschData || []).map((r: any) => r.id)));
        }
      } else {
        setRescheduledInstIds(new Set());
      }

      // Pending penalties (unpaid) for loans the user has scope on
      const penData = await fetchAllPages<any>((from, to) => scopeRows(supabase
        .from("penalties")
        .select("id, amount, loan_id, created_at, loans:loan_id(client_id, status, remaining_balance, clients:client_id(id, name))")
        .eq("paid", false)
        .is("cancelled_at", null)
        .lte("created_at", selectedDate + "T23:59:59")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to)) as any);
      if (!isStale()) {
        setPendingPenalties(((penData as any[]) || [])
          .filter((p) => isLoanActive(p.loans || {}))
          .map((p) => ({
            id: p.id,
            amount: Number(p.amount),
            loan_id: p.loan_id,
            clientId: p.loans?.client_id ?? "",
            clientName: p.loans?.clients?.name ?? "Cliente",
            created_at: p.created_at,
          })));
      }
    } catch (err) {
      console.error("[DailyCashPage] fetchData failed:", err);
      if (!isStale()) {
        setPendingInstallments([]);
        setSelectedInstallmentIds(new Set());
        setPendingPenalties([]);
        if (!silent) toast.error("Erro ao carregar rota do dia. Tente atualizar.");
      }
    } finally {
      if (!isStale()) {
        // Atualiza o resumo unificado dentro do mesmo ciclo para evitar piscadas.
        try {
          setSummaryLoading(true);
          const s = await getDailyCollectionSummary(selectedDate, {
            workerId: effectiveWorkerId,
            adminId: effectiveAdminId,
          });
          if (!isStale()) setDailySummary(s);
        } catch {
          // mantém valores anteriores
        } finally {
          if (!isStale()) setSummaryLoading(false);
        }
        if (!silent) setLoading(false);
        if (silent) setIsRefreshing(false);
      }
    }
  }, [selectedDate, effectiveWorkerId, effectiveAdminId, scopeArg, scopeRows]);

  useEffect(() => { if (dateReady) fetchData(); }, [fetchData, dateReady]);

  const refreshDataInBackground = useCallback(() => {
    if (!isMountedRef.current) return;
    void fetchData({ silent: true });
  }, [fetchData]);

  // === Payment handler: wait for server confirmation (no premature optimistic UI) ===
  const handlePay= async (id: string) => {
    if (isSubmitting || payLockRef.current) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para registrar."); return; }

    const inst = pendingInstallments.find(i => i.id === id);
    if (!inst) return;
    if (!canActOnRouteInstallment(inst)) {
      toast.error("Registro incompleto: empréstimo ou cliente ausente.");
      return;
    }
    const safeClientId = getInstClientId(inst)!;
    const safeClientName = getInstClientName(inst);
    const fullInstAmount = Number(inst.amount);
    const remaining = Number((inst as any).loans?.remaining_balance ?? (inst as any).remaining_balance ?? 0);

    const penaltyValue = parsePenaltyInput(payPenaltyAmount);
    if (penaltyValue === null) { toast.error("Valor de multa inválido"); return; }

    let paidValue = 0;
    if (!(penaltyValue > 0 && payPenaltyMode === "penalty_only")) {
      const { amount, error: amountError } = validatePaymentAmount(payState, fullInstAmount, remaining);
      if (amountError) { toast.error(amountError); return; }
      paidValue = amount;
    }
    const plan = resolvePenaltyPaymentPlan({ penaltyRaw: payPenaltyAmount, mode: payPenaltyMode, regularAmount: paidValue });
    if (plan.kind === "invalid") { toast.error(plan.error); return; }
    if (plan.kind === "needs_mode") { toast.error(PENALTY_MODE_REQUIRED_MESSAGE); return; }

    if (plan.kind === "regular_and_penalty" || plan.kind === "penalty_only") {
      const isOnly = plan.kind === "penalty_only";
      const ok = await confirm({
        title: isOnly ? "Confirmar somente multa?" : "Confirmar parcela + multa?",
        description: isOnly
          ? "O cliente não está pagando nenhuma parcela. O saldo, o vencimento e o atraso continuarão iguais."
          : "A parcela será abatida normalmente. A multa será registrada separadamente.",
        affected: [
          { label: "Cliente", value: safeClientName },
          { label: "Parcela", value: formatCurrency(plan.regular) },
          { label: "Multa", value: formatCurrency(plan.penalty) },
          { label: "Total recebido", value: formatCurrency(plan.regular + plan.penalty) },
        ],
        confirmText: "Confirmar",
      });
      if (!ok) return;
    }

    payLockRef.current = true;
    setIsSubmitting(true);
    try {
      await assertCashOpen(payDate, activeCashScope);
      if (plan.kind === "normal") {
        if (paidValue > 0) {
          await registerPayment({
            loanId: inst.loan_id, amount: paidValue,
            clientId: safeClientId, clientName: safeClientName,
            cashDate: payDate, origin: "rota",
            installmentId: inst.id, startInstNumber: inst.number,
            observation: resolveObservation(payState, fullInstAmount),
          });
          toast.success(`Pagamento: ${formatCurrency(paidValue)} registrado!`);
        }
      } else {
        await registerRoutePaymentWithPenalty({
          installmentId: inst.id,
          cashDate: payDate,
          mode: plan.kind,
          regularAmount: plan.regular,
          penaltyAmount: plan.penalty,
          observation: plan.kind === "regular_and_penalty" ? resolveObservation(payState, fullInstAmount) : null,
          operationId: (() => {
            // Mesmo operation_id para repetições da MESMA tentativa (ex.: falha de rede).
            const sig = [inst.id, payDate, plan.kind, plan.regular, plan.penalty].join("|");
            if (!payOpRef.current || payOpRef.current.sig !== sig) payOpRef.current = { sig, id: newOperationId() };
            return payOpRef.current.id;
          })(),
        });
        toast.success(plan.kind === "penalty_only"
          ? `Multa: ${formatCurrency(plan.penalty)} registrada!`
          : `Parcela + multa: ${formatCurrency(plan.regular + plan.penalty)} registrado!`);
      }
      resetPayDialog();
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handlePay] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Erro ao registrar pagamento. O cliente continua em pendentes.");
    } finally {
      payLockRef.current = false;
      setIsSubmitting(false);
    }
  };


  const resetPayDialog = () => {
    payOpRef.current = null;
    setPayState(createPaymentAmountState()); setPayPenaltyAmount(""); setPayPenaltyMode(null); setPayDate(selectedDate); setPayDialogId(null);
  };

  /** Congela no momento da marcação todos os dados do "Não pagou" (nunca recalculados depois). */
  const buildNotPaidMetadata = (inst: InstallmentWithLoan, reason: string) => {
    const loan: any = getInstLoan(inst) || {};
    const instAmount = Number((inst as any).amount) || 0;
    const total = Number(loan.installment_count) || null;
    const remaining = Number(loan.remaining_balance);
    const totalAmount = Number(loan.total_amount);
    const units = instAmount > 0 && Number.isFinite(remaining) && Number.isFinite(totalAmount)
      ? Math.max(0, Math.round(((totalAmount - remaining) / instAmount) * 100) / 100) : null;
    const fmt = (n: number) => String(n).replace(".", ",");
    return {
      client_id: getInstClientId(inst),
      client_name: getInstClientName(inst),
      loan_id: (inst as any).loan_id,
      installment_id: inst.id,
      installment_number: (inst as any).number ?? null,
      total_installments: total,
      expected_amount: Math.max(0, instAmount - Number((inst as any).paid_amount || 0)),
      installment_amount: instAmount,
      due_date: (inst as any).due_date ?? null,
      overdue_days: getOverdueDays(inst),
      reason: reason || null,
      remaining_balance: Number.isFinite(remaining) ? remaining : null,
      installment_progress: units != null && total ? `${fmt(units)}/${total}` : null,
      remaining_installments: units != null && total ? Math.max(0, Math.round((total - units) * 100) / 100) : null,
      payment_type: loan.payment_type ?? null,
      cash_date: selectedDate,
      frozen_at: new Date().toISOString(),
    };
  };

  const handleNotPaid= async (id: string) => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para registrar."); return; }

    const inst = pendingInstallments.find(i => i.id === id);
    if (!inst) return;
    if (!canActOnRouteInstallment(inst)) {
      toast.error("Registro incompleto: empréstimo ou cliente ausente.");
      return;
    }
    const safeClientId = getInstClientId(inst)!;
    const safeClientName = getInstClientName(inst);

    const obs = composeNotPaidObservation(notPaidReason, notPaidObs);
    setIsSubmitting(true);
    try {
      // Marcação de não pagamento sempre na data do caixa ATIVO.
      await assertCashOpen(selectedDate, activeCashScope);
      const { data: { session } } = await supabase.auth.getSession();

      // Evita duplicidade: se já existe marcação para esta parcela no dia, não repete o evento.
      const { data: existingMark } = await supabase
        .from("not_paid_marks")
        .select("id")
        .eq("mark_date", selectedDate)
        .eq("installment_id", inst.id)
        .maybeSingle();
      if (existingMark) {
        toast.info("Esta parcela já está marcada como “Não Pagou” hoje.");
        setNotPaidDialogId(null);
        await fetchData();
        return;
      }
      const { error: insertErr } = await supabase
        .from("not_paid_marks")
        .upsert({
          mark_date: selectedDate, installment_id: inst.id,
          loan_id: inst.loan_id, client_id: safeClientId,
          observation: obs || null,
          user_id: session?.user?.id,
        }, { onConflict: "mark_date,installment_id", ignoreDuplicates: true });
      if (insertErr) throw insertErr;
      await createDailyEvent({
        cash_date: selectedDate,
        event_type: "nao_pagou",
        client_id: safeClientId,
        loan_id: inst.loan_id,
        installment_id: inst.id,
        observation: obs || `Não pagou - ${safeClientName}`,
        origin: "rota",
        metadata: buildNotPaidMetadata(inst, obs),
      });
      setSelectedInstallmentIds(prev => { const n = new Set(prev); n.delete(id); return n; });
      setNotPaidObs("");
      setShowNotPaidObs(false);
      setNotPaidReason("Não encontrado");
      setNotPaidDialogId(null);
      toast.info("Marcado como 'Não Pagou'");
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handleNotPaid] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Erro ao marcar como 'Não Pagou'.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Pagamento em lote: 1 parcela por cliente, valor = LEAST(parcela, saldo).
  const batchPaySelection = pendingInstallments
    .filter(i => selectedInstallmentIds.has(i.id))
    .filter(canActOnRouteInstallment);
  const batchPayTotal = batchPaySelection.reduce((s, i) => {
    const amt = Number(i.amount) || 0;
    const rem = Number(getInstLoan(i)?.remaining_balance ?? amt);
    return s + Math.max(0, Math.min(amt, rem));
  }, 0);

  const handleBatchPay = async () => {
    if (batchPayLockRef.current || isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para registrar."); return; }
    if (batchPaySelection.length === 0) return;
    batchPayLockRef.current = true;
    setBatchPaying(true);
    setIsSubmitting(true);
    try {
      await assertCashOpen(selectedDate, activeCashScope);
      const { data, error } = await supabase.rpc("register_route_batch_payments_tx" as any, {
        p_cash_date: selectedDate,
        p_installment_ids: batchPaySelection.map(i => i.id),
      } as any);
      if (error) throw error;
      const res = data as any;
      setSelectedInstallmentIds(new Set());
      setBatchPayDialogOpen(false);
      toast.success(`${res?.count ?? batchPaySelection.length} pagamento(s) registrado(s): ${formatCurrency(Number(res?.total ?? 0))}`);
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handleBatchPay] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Erro no pagamento em lote. Nada foi registrado.");
    } finally {
      batchPayLockRef.current = false;
      setBatchPaying(false);
      setIsSubmitting(false);
    }
  };

  const handleBatchNotPaid= async () => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para registrar."); return; }

    const selectedInsts = pendingInstallments
      .filter(i => selectedInstallmentIds.has(i.id))
      .filter(canActOnRouteInstallment);
    if (selectedInsts.length === 0) return;

    const obs = composeNotPaidObservation(batchNotPaidReason, batchNotPaidObs);
    setIsSubmitting(true);
    try {
      const { data: { session: s2 } } = await supabase.auth.getSession();
      const inserts = selectedInsts.map(inst => ({
        mark_date: selectedDate,
        installment_id: inst.id,
        loan_id: inst.loan_id,
        client_id: getInstClientId(inst)!,
        observation: obs || null,
        user_id: s2?.user?.id,
      }));
      const { error: insertErr } = await supabase
        .from("not_paid_marks")
        .upsert(inserts, { onConflict: "mark_date,installment_id", ignoreDuplicates: true });
      if (insertErr) throw insertErr;
      for (const inst of selectedInsts) {
        await createDailyEvent({
          cash_date: selectedDate,
          event_type: "nao_pagou",
          client_id: getInstClientId(inst)!,
          loan_id: inst.loan_id,
          installment_id: inst.id,
          observation: obs || `Não pagou - ${getInstClientName(inst)}`,
          origin: "rota",
          metadata: buildNotPaidMetadata(inst, obs),
        });
      }
      setSelectedInstallmentIds(new Set());
      setBatchNotPaidDialogOpen(false);
      setBatchNotPaidObs("");
      setShowBatchNotPaidObs(false);
      setBatchNotPaidReason("Não encontrado");
      toast.info(`${selectedInsts.length} parcela(s) marcada(s) como 'Não Pagou'`);
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handleBatchNotPaid] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Erro ao marcar parcelas.");
    } finally {
      setIsSubmitting(false);
    }
  };


  const toggleSelectForNotPaid = (id: string) => {
    setSelectedInstallmentIds(prev => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const toggleSelectAll = () => {
    const currentFiltered = filteredPending;
    const allSelected = currentFiltered.every(i => selectedInstallmentIds.has(i.id));
    if (allSelected) {
      setSelectedInstallmentIds(prev => {
        const n = new Set(prev);
        currentFiltered.forEach(i => n.delete(i.id));
        return n;
      });
    } else {
      setSelectedInstallmentIds(prev => {
        const n = new Set(prev);
        currentFiltered.forEach(i => n.add(i.id));
        return n;
      });
    }
  };

  const selectAllOverdue = () => {
    setSelectedInstallmentIds(prev => {
      const n = new Set(prev);
      overdueItems.forEach(i => n.add(i.id));
      return n;
    });
  };

  const selectAllToday = () => {
    setSelectedInstallmentIds(prev => {
      const n = new Set(prev);
      todayItems.forEach(i => n.add(i.id));
      return n;
    });
  };

  const handleUndoNotPaid= async (markId: string) => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para desfazer."); return; }
    const mark = notPaidMarks.find(m => m.id === markId);
    const ok = await confirm({
      title: 'Desfazer marcação "não pagou"?',
      description: "A parcela voltará a aparecer como pendente na rota.",
      affected: mark ? [{ label: "Cliente", value: (mark as any).installment?.loans?.clients?.name || "—" }] : undefined,
      confirmText: "Desfazer", destructive: true,
    });
    if (!ok) return;
    setIsSubmitting(true);

    // 'mark' já calculado acima
    // Optimistic: remove from not-paid (will come back to pending on refresh)
    setNotPaidMarks(prev => prev.filter(m => m.id !== markId));
    if (mark) localActionedLoanIds.current.delete(mark.loan_id);

    try {
      const { error: delErr } = await supabase.from("not_paid_marks").delete().eq("id", markId);
      if (delErr) throw delErr;
      if (mark) {
        const { data: events } = await (supabase.from("daily_events")
          .select("id").eq("event_type", "nao_pagou")
          .eq("installment_id", mark.installment_id)
          .eq("cash_date", selectedDate) as unknown as QueryResult<{ id: string }>);
        for (const ev of (events || [])) {
          await reverseDailyEvent(ev.id);
        }
      }
      toast.success("Marcação desfeita!");
    } catch (err) {
      console.error("[handleUndoNotPaid] failed", err);
      toast.error("Não foi possível desfazer. Recarregando dados...");
    } finally {
      setIsSubmitting(false);
      refreshDataInBackground();
    }
  };

  const handleUndoPenaltyOperation = async (group: PaidGroup) => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para desfazer."); return; }
    if (!group.operationId) return;
    const ok = await confirm({
      title: group.paymentMode === "penalty_only" ? "Desfazer multa?" : "Desfazer parcela + multa?",
      description: group.paymentMode === "penalty_only"
        ? "A multa recebida será estornada. A parcela não é alterada."
        : "A parcela e a multa serão estornadas juntas.",
      affected: [
        { label: "Cliente", value: group.clientName || "—" },
        { label: "Total", value: formatCurrency(group.totalPaid) },
      ],
      confirmText: "Desfazer", destructive: true,
    });
    if (!ok) return;
    setIsSubmitting(true);
    try {
      await reverseRoutePaymentWithPenalty({ operationId: group.operationId });
      if (group.loanId) localActionedLoanIds.current.delete(group.loanId);
      toast.success("Operação desfeita!");
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handleUndoPenaltyOperation] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Não foi possível desfazer.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUndoPayment = async (movementId: string) => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para desfazer."); return; }
    if (!movementId) { toast.error("Aguarde a sincronização antes de desfazer."); refreshDataInBackground(); return; }
    // Localizar SEMPRE pelo movementId: dois pagamentos do mesmo empréstimo
    // são movimentações distintas.
    const group = findPaidGroupByMovement(paidGroups, movementId);
    const ok = await confirm({
      title: "Desfazer pagamento?",
      description: "O valor sairá do caixa e a parcela voltará a ficar pendente.",
      affected: group ? [
        { label: "Cliente", value: group.clientName || "—" },
        { label: "Valor", value: formatCurrency(group.totalPaid) },
      ] : undefined,
      confirmText: "Desfazer", destructive: true,
    });
    if (!ok) return;
    setIsSubmitting(true);

    // Otimista: remover SOMENTE o card desta movimentação.
    setPaidGroups(prev => removePaidGroupByMovement(prev, movementId));
    if (group?.loanId) localActionedLoanIds.current.delete(group.loanId);


    try {
      await reversePayment({ movementId });
      toast.success("Pagamento desfeito!");
    } catch (err) {
      console.error("[handleUndoPayment] failed", err);
      toast.error("Não foi possível desfazer o pagamento. Recarregando dados...");
    } finally {
      setIsSubmitting(false);
      refreshDataInBackground();
    }
  };

  const submitReopenRequest = async () => {
    if (reopenRequestReason.trim().length < 3) return;
    setIsSubmittingReopenRequest(true);
    try {
      const { data: { session: s } } = await supabase.auth.getSession();
      const uid = s?.user?.id ?? null;
      let workerName: string | null = null;
      let workerId: string | null = null;
      if (uid) {
        const { data: w } = await supabase
          .from("workers").select("id, nome").eq("auth_user_id", uid).maybeSingle();
        if (w) { workerId = (w as any).id ?? null; workerName = (w as any).nome ?? null; }
      }
      await logAction(
        "solicitar_reabertura_caixa" as any,
        "cash",
        null,
        null,
        {
          cash_date: selectedDate,
          worker_id: workerId,
          worker_name: workerName,
          reason: reopenRequestReason.trim(),
          status: "pending",
          requested_at: new Date().toISOString(),
        },
        `Solicitação de reabertura (${selectedDate}): ${reopenRequestReason.trim()}`,
        workerId,
      );
      toast.success("Solicitação enviada ao administrador.");
      setReopenRequestDialogOpen(false);
      setReopenRequestReason("");
    } catch (err) {
      console.error("[submitReopenRequest] failed", err);
      toast.error("Não foi possível enviar a solicitação. Tente novamente.");
    } finally {
      setIsSubmittingReopenRequest(false);
    }
  };



  const handleQuitarEmprestimo= async (instId: string) => {
    if (isSubmitting) return;
    if (readOnly) { toast.error("Modo visualização: ações bloqueadas."); return; }
    if (isClosed) { toast.error("Caixa fechado. Reabra para registrar."); return; }

    const inst = pendingInstallments.find(i => i.id === instId);
    if (!inst) return;
    if (!canActOnRouteInstallment(inst)) {
      toast.error("Registro incompleto: empréstimo ou cliente ausente.");
      return;
    }

    setIsSubmitting(true);
    try {
      // Quitação sempre na data do caixa ATIVO.
      await assertCashOpen(quitarDate, activeCashScope);
      await settleLoan({

        loanId: inst.loan_id,
        clientId: getInstClientId(inst)!,
        clientName: getInstClientName(inst),
        cashDate: quitarDate,
        origin: "rota",
        installmentId: inst.id,
      });
      setQuitarDialogId(null);
      toast.success("Empréstimo quitado!");
      await fetchData({ silent: true });
    } catch (err: any) {
      console.error("[handleQuitarEmprestimo] failed", err);
      if (!reportFinancialError(err)) toast.error(err?.message || "Erro ao quitar empréstimo.");
    } finally {
      setIsSubmitting(false);
    }
  };


  // Summary values
  const totalPaidValue = paidGroups.reduce((s, g) => s + g.totalPaid, 0);
  const totalTodayValue = todayItems.reduce((s, i) => s + Math.max(0, Number(i.amount) - Number(i.paid_amount)), 0);
  const totalOverdueValue = overdueItems.reduce((s, i) => s + Math.max(0, Number(i.amount) - Number(i.paid_amount)), 0);
  const totalTreated = paidGroups.length + notPaidMarks.length;
  const totalAll = totalTreated + pendingInstallments.length;

  // === Compact pending row ===
  const renderPendingRow = (inst: InstallmentWithLoan) => {
    // Defensive: render minimal "incomplete record" row if loan/client are missing
    if (!isValidRouteInstallment(inst)) {
      return (
        <div
          key={safeKey("pending-incomplete", inst.id, inst.loan_id)}
          className="rounded-lg border border-dashed border-muted-foreground/30 bg-muted/20 px-3 py-2 flex items-center justify-between"
        >
          <div className="min-w-0">
            <span className="font-semibold text-sm block truncate">Registro incompleto</span>
            <span className="text-[11px] text-muted-foreground">
              Parcela {inst.number} • {formatCurrency(Number(inst.amount))}
            </span>
          </div>
          {inst.loan_id && (
            <Button size="sm" variant="outline" onClick={() => navigate(`/loans/${inst.loan_id}`)}>
              <Eye className="h-3.5 w-3.5 mr-1" /> Ver detalhes
            </Button>
          )}
        </div>
      );
    }

    const loan = getInstLoan(inst)!;
    const clientName = getInstClientName(inst);
    const clientId = getInstClientId(inst)!;
    const remainingBalance = Number(loan.remaining_balance);
    const instAmount = Number(inst.amount);
    const overdueDays = getOverdueDays(inst);
    const isOverdue = overdueDays > 0;
    const isSelected = selectedInstallmentIds.has(inst.id);
    const progress = calculateLoanProgress({
      totalAmount: Number(loan.total_amount),
      remainingBalance,
      installmentCount: loan.installment_count,
    });
    const accumulatedPaid = progress.totalPaid;
    const missingForInstallment = installmentMissingAmount({
      amount: inst.amount,
      paid_amount: inst.paid_amount,
      loan_remaining_balance: remainingBalance,
    });

    return (
      <div
        key={safeKey("pending", inst.id, inst.loan_id)}
        className={`rounded-lg border overflow-hidden transition-all ${
          overdueDays >= 7
            ? "bg-card-overdue-high border-destructive/30"
            : overdueDays >= 3
              ? "bg-card-overdue-soft border-warning/30"
              : overdueDays >= 1
                ? "bg-card-overdue-mid border-primary/30"
                : "bg-card-due-today-bg border-border"
        } ${isSelected ? "ring-2 ring-primary/40" : ""}`}
      >
        <div className="flex items-center gap-2 px-3 pt-2.5 pb-1">
          <Checkbox
            checked={isSelected}
            onCheckedChange={() => toggleSelectForNotPaid(inst.id)}
            disabled={isClosed}
            className="shrink-0 h-4 w-4"
          />
          <div className="flex-1 min-w-0">
            <span className="font-bold text-base truncate block">{clientName}</span>
            <div className="flex items-center justify-between gap-2 mt-1">
              <span className="text-sm font-extrabold tabular-nums text-foreground">
                Saldo: {formatCurrency(remainingBalance)}
              </span>
              {rescheduledInstIds.has(inst.id) && (
                <TooltipProvider delayDuration={100}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 leading-none font-semibold border-blue-500/50 text-blue-600 bg-blue-500/10 cursor-help">
                        <CalendarClock className="h-2.5 w-2.5 mr-0.5" /> Reagendada
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="text-xs">Esta parcela teve sua data de vencimento alterada.</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
              {isOverdue && (
                <Badge
                  variant="outline"
                  className="text-[10px] px-1.5 py-0 h-4 leading-none font-semibold border-destructive/50 text-destructive bg-destructive/10"
                >
                  Atraso {overdueDays}d
                </Badge>
              )}
            </div>
            {missingForInstallment > 0 && (
              <div className="mt-0.5">
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  Faltam {formatCurrency(missingForInstallment)} para completar a parcela
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 mt-0.5">
              <span className="min-w-0 text-[11px] text-muted-foreground tabular-nums">
                {progress.progressFormatted} • Parcela: {formatCurrency(instAmount)} • Pago: {formatCurrency(accumulatedPaid)}
              </span>
              <span className={`text-[11px] font-medium tabular-nums ${isOverdue ? "text-destructive" : "text-muted-foreground"}`}>
                Vence: {formatRouteDate(inst.due_date)}
              </span>
            </div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="p-1.5 -mr-1 rounded-md hover:bg-muted shrink-0">
                <MoreVertical className="h-4 w-4 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={isClosed} onClick={() => { if (isClosed) return; setQuitarDialogId(inst.id); }} title={actionsBlockedTitle || undefined}>
                <DollarSign className="mr-2 h-4 w-4" /> Quitar Empréstimo
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isClosed} onClick={() => { if (isClosed) return; navigate(`/clients/${clientId}/new-loan?renewFrom=${inst.loan_id}&date=${selectedDate}`); }} title={actionsBlockedTitle || undefined}>
                <Plus className="mr-2 h-4 w-4" /> Renovar
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isClosed || !canActOnRouteInstallment(inst)}
                title={actionsBlockedTitle || undefined}
                onClick={() => {
                  if (isClosed || !canActOnRouteInstallment(inst)) return;
                  const returnParams = new URLSearchParams(searchParams);
                  returnParams.set("date", selectedDate);
                  returnParams.set("routeFilter", pendingFilter);
                  returnParams.set("routeSearch", clientSearch);
                  const params = new URLSearchParams({
                    action: "renegotiate",
                    date: selectedDate,
                    returnTo: `/?${returnParams.toString()}`,
                  });
                  navigate(`/loans/${inst.loan_id}?${params.toString()}`);
                }}
              >
                <RefreshCw className="mr-2 h-4 w-4" /> Renegociar
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!clientId}
                onClick={() => {
                  if (!clientId) return;
                  const returnParams = new URLSearchParams(searchParams);
                  returnParams.set("date", selectedDate);
                  returnParams.set("routeFilter", pendingFilter);
                  returnParams.set("routeSearch", clientSearch);
                  sessionStorage.setItem(ROUTE_SCROLL_KEY, String(window.scrollY || document.querySelector("main")?.scrollTop || 0));
                  setSearchParams(returnParams, { replace: true });
                  navigate(`/clients/${clientId}/financial-profile`);
                }}
              >
                <BarChart3 className="mr-2 h-4 w-4" /> Perfil financeiro
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate(`/loans/${inst.loan_id}`)}>
                <Eye className="mr-2 h-4 w-4" /> Ver detalhes
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate(`/clients/${clientId}`)}>
                <History className="mr-2 h-4 w-4" /> Histórico do cliente
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Action buttons */}
        <div className="flex border-t border-border">
          <Dialog open={payDialogId === inst.id} onOpenChange={(o) => { if (o && isClosed) return; setPayDialogId(o ? inst.id : null); if (!o) resetPayDialog(); }}>
            <DialogTrigger asChild>
              <button type="button" disabled={isClosed} title={actionsBlockedTitle || undefined} className="flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-success hover:bg-success/5 transition-colors border-r border-border disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent">
                <CheckCircle className="h-3.5 w-3.5" /> PAGOU
              </button>
            </DialogTrigger>
            <DialogContent
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="flex max-h-[calc(100dvh-1.5rem)] flex-col gap-3 overflow-hidden"
            >
              <DialogHeader className="shrink-0"><DialogTitle>Registrar Pagamento</DialogTitle></DialogHeader>
              <div className="-mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 pb-1">
                <p className="text-sm text-muted-foreground">
                  {clientName} — Saldo: {formatCurrency(remainingBalance)} — Parcela: {formatCurrency(instAmount)}
                </p>
                {(() => {
                  const penVal = parsePenaltyInput(payPenaltyAmount) ?? 0;
                  const onlyPenalty = penVal > 0 && payPenaltyMode === "penalty_only";
                  const regVal = onlyPenalty ? 0 : (validatePaymentAmount(payState, instAmount, remainingBalance).amount || 0);
                  return (
                    <>
                      <div className={onlyPenalty ? "opacity-40 pointer-events-none" : ""} aria-disabled={onlyPenalty}>
                        <PaymentAmountSelector
                          installmentAmount={instAmount}
                          remainingBalance={remainingBalance}
                          state={payState}
                          onChange={setPayState}
                          disabled={onlyPenalty}
                        />
                      </div>
                      <div className="rounded-md border border-warning/50 bg-warning/10 p-2">
                        <Label>Multa cobrada neste pagamento</Label>
                        <MoneyInput placeholder="0,00" value={payPenaltyAmount}
                          data-testid="route-penalty-amount"
                          onChange={(e) => {
                            const v = e.target.value;
                            setPayPenaltyAmount(v);
                            if (!((parsePenaltyInput(v) ?? 0) > 0)) setPayPenaltyMode(null);
                          }} />
                        <p className="text-[10px] text-muted-foreground mt-0.5">A multa é contabilizada separadamente e não reduz o saldo da parcela.</p>
                      </div>
                      {penVal > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs text-muted-foreground">{PENALTY_MODE_REQUIRED_MESSAGE}</p>
                          <div className="grid grid-cols-2 gap-2">
                            <Button type="button" variant={payPenaltyMode === "regular_and_penalty" ? "default" : "outline"} onClick={() => setPayPenaltyMode("regular_and_penalty")}>Parcela + multa</Button>
                            <Button type="button" variant={payPenaltyMode === "penalty_only" ? "default" : "outline"} onClick={() => setPayPenaltyMode("penalty_only")}>Somente multa</Button>
                          </div>
                          {payPenaltyMode && (
                            <div className="rounded-md bg-muted/50 p-2 text-xs tabular-nums space-y-0.5">
                              <div>Parcela: {formatCurrency(regVal)}</div>
                              <div>Multa: {formatCurrency(penVal)}</div>
                              <div className="font-semibold">Total recebido: {formatCurrency(regVal + penVal)}</div>
                              <div>Saldo antes: {formatCurrency(remainingBalance)}</div>
                              {onlyPenalty ? (
                                <>
                                  <div>Saldo sem alteração</div>
                                  <div>Vencimento sem alteração</div>
                                </>
                              ) : (
                                <div>Saldo estimado depois: {formatCurrency(Math.max(0, remainingBalance - regVal))}</div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
                <div>
                  <Label>Data do pagamento</Label>
                  <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                </div>
                <p className="text-xs text-muted-foreground">💡 Valor excedente abate parcelas seguintes.</p>
              </div>
              <div className="-mb-1 shrink-0 border-t border-border/60 pt-3">
                <Button onClick={() => handlePay(inst.id)} className="w-full bg-success hover:bg-success/90" disabled={isSubmitting || ((parsePenaltyInput(payPenaltyAmount) ?? 0) > 0 && !payPenaltyMode)}>
                  {isSubmitting ? "Processando..." : "Confirmar Pagamento"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={notPaidDialogId === inst.id} onOpenChange={(o) => { if (o && isClosed) return; setNotPaidDialogId(o ? inst.id : null); if (!o) { setNotPaidObs(""); setShowNotPaidObs(false); setNotPaidReason("Não encontrado"); } }}>
            <DialogTrigger asChild>
              <button type="button" disabled={isClosed} title={actionsBlockedTitle || undefined} className="flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold text-destructive hover:bg-destructive/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent">
                <XCircle className="h-3.5 w-3.5" /> NÃO PAGOU
              </button>
            </DialogTrigger>
            <DialogContent onOpenAutoFocus={(e) => e.preventDefault()}>
              <DialogHeader><DialogTitle>Marcar Não Pagou</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  {clientName} — Parcela {inst.number} — {formatCurrency(instAmount)}
                </p>
                <div>
                  <Label>Motivo</Label>
                  <Select value={notPaidReason} onValueChange={setNotPaidReason}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {NOT_PAID_REASONS.map((r) => (
                        <SelectItem key={r} value={r}>{r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {showNotPaidObs ? (
                  <div>
                    <Label>Observação (opcional)</Label>
                    <Textarea placeholder="Ex: Cliente não atendeu..." value={notPaidObs} onChange={(e) => setNotPaidObs(e.target.value)} />
                  </div>
                ) : (
                  <button type="button" className="text-sm text-primary hover:underline" onClick={() => setShowNotPaidObs(true)}>
                    + adicionar observação
                  </button>
                )}
                <Button onClick={() => handleNotPaid(inst.id)} variant="destructive" className="w-full" disabled={isSubmitting}>
                  {isSubmitting ? "Salvando..." : "Confirmar Não Pagou"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>

        {/* Quitar Dialog */}
        <Dialog open={quitarDialogId === inst.id} onOpenChange={(o) => { if (!o) { setQuitarDialogId(null); setQuitarDate(selectedDate); } }}>
          <DialogContent onOpenAutoFocus={(e) => e.preventDefault()}>
            <DialogHeader><DialogTitle>Quitar Empréstimo</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <p className="text-sm font-medium">{clientName}</p>
              <div className="rounded-lg border p-3 space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Saldo restante:</span><span className="font-bold text-foreground">{formatCurrency(remainingBalance)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Parcela:</span><span className="text-muted-foreground">{formatCurrency(instAmount)}</span></div>
                <div className="border-t pt-1 mt-1 flex justify-between"><span className="font-semibold">Total a quitar:</span><span className="font-bold text-primary">{formatCurrency(remainingBalance)}</span></div>
              </div>
              <div>
                <Label>Data do pagamento</Label>
                <Input type="date" value={quitarDate} onChange={(e) => setQuitarDate(e.target.value)} />
              </div>
              <Button onClick={() => handleQuitarEmprestimo(inst.id)} className="w-full bg-success hover:bg-success/90" disabled={isSubmitting}>
                {isSubmitting ? "Processando..." : "Confirmar Quitação"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    );
  };

  // === Paid row ===
  const renderPaidRow = (group: PaidGroup) => {
    const isSettled = group.hasFrozenProgress && (group.remainingAfter ?? 1) <= 0.01;
    const isPenaltyOnly = group.paymentMode === "penalty_only";
    const isWithPenalty = group.paymentMode === "regular_and_penalty";
    return (
      <div key={safeKey("paid", group.movementId || group.eventId || group.loanId, group.createdAt, group.totalPaid)} className={`rounded-lg border px-3 py-2 ${isPenaltyOnly ? "border-warning/50 bg-warning/10" : "border-success/30 bg-card"}`}>
        {(isPenaltyOnly || isWithPenalty) && (
          <div className={`text-[10px] font-semibold uppercase ${isPenaltyOnly ? "text-warning" : "text-success"}`}>
            {isPenaltyOnly ? "Pagou somente multa" : "Pagou parcela + multa"}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sm truncate">{group.clientName}</span>
          <div className="flex items-center gap-2">
            {isSettled && (
              <Badge className="bg-success text-success-foreground text-[10px] px-1.5 py-0">Quitado</Badge>
            )}
            <span className="font-bold text-sm text-success shrink-0">+{formatCurrency(group.totalPaid)}</span>
            {!isClosed && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="p-1 rounded-md hover:bg-muted shrink-0">
                    <MoreVertical className="h-4 w-4 text-muted-foreground" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => (group.operationId ? handleUndoPenaltyOperation(group) : handleUndoPayment(group.movementId))} className="text-destructive">
                    Desfazer pagamento
                  </DropdownMenuItem>
                  {group.loanId && (
                    <DropdownMenuItem onClick={() => navigate(`/loans/${group.loanId}`)}>
                      <Eye className="mr-2 h-4 w-4" /> Ver detalhes
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
        {(isPenaltyOnly || isWithPenalty) && (
          <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums leading-tight">
            Parcela: {formatCurrency(group.regularAmount ?? 0)}
            <span className="mx-1">•</span>
            {isPenaltyOnly ? "Multa recebida" : "Multa"}: <span className="text-warning font-medium">{formatCurrency(group.penaltyAmount ?? 0)}</span>
            <span className="mx-1">•</span>
            {isPenaltyOnly ? "Total recebido" : "Total"}: <span className="text-foreground font-medium">{formatCurrency(group.totalPaid)}</span>
          </div>
        )}
        {isPenaltyOnly ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground leading-tight">
            <div className="font-medium text-foreground">Parcela permanece em aberto</div>
            <div>Saldo sem alteração: {formatCurrency(group.remainingAfter ?? 0)} • Vencimento original mantido</div>
          </div>
        ) : group.hasFrozenProgress ? (
          <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums leading-tight">
            <div>
              Parcelas: <span className="text-foreground font-medium">{group.progressBeforeFormatted} → {group.progressAfterFormatted}</span>
              {group.progressDeltaFormatted && (
                <span className="ml-1 text-success">({group.progressDeltaFormatted} parcela{group.progressDeltaFormatted === "+1" ? "" : "s"})</span>
              )}
            </div>
            <div>
              Pago: {formatCurrency(group.paidBefore ?? 0)} → <span className="text-foreground font-medium">{formatCurrency(group.paidAfter ?? 0)}</span>
              <span className="mx-1">•</span>
              Saldo: {formatCurrency(group.remainingBefore ?? 0)} → <span className="text-foreground font-medium">{formatCurrency(group.remainingAfter ?? 0)}</span>
            </div>
          </div>
        ) : (
          <div className="mt-0.5 text-[11px] text-muted-foreground leading-tight italic">
            {INCOMPLETE_HISTORY_LABEL}
          </div>
        )}
      </div>
    );
  };


  // === Not-paid row ===
  const renderNotPaidRow = (mark: NotPaidMark & { installment?: InstallmentWithLoan }) => {
    const inst = mark.installment;
    return (
      <div key={safeKey("not-paid", mark.id, mark.installment_id, mark.loan_id)} className="flex items-center justify-between rounded-lg border border-destructive/30 bg-card px-3 py-2">
        <div className="min-w-0">
          <span className="font-semibold text-sm truncate block">{inst ? getInstClientName(inst) : "Cliente"}</span>
          {mark.observation && <p className="text-[10px] text-muted-foreground italic">"{mark.observation}"</p>}
        </div>
        {!isClosed && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button className="p-1 rounded-md hover:bg-muted shrink-0">
                <MoreVertical className="h-4 w-4 text-muted-foreground" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => handleUndoNotPaid(mark.id)} className="text-destructive">
                Desfazer
              </DropdownMenuItem>
              {inst && (
                <DropdownMenuItem onClick={() => navigate(`/loans/${inst.loan_id}`)}>
                  <Eye className="mr-2 h-4 w-4" /> Ver detalhes
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  };

  // Render sections for pending
  const renderPendingSections = () => {
    if (pendingFilter === "all") {
      return (
        <>
          {filteredToday.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between border-b border-primary/20 pb-1.5 mb-1">
                <h3 className="text-xs font-bold text-primary uppercase tracking-wider flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" /> HOJE ({filteredToday.length})
                </h3>
                <button className="text-[10px] text-primary hover:underline" onClick={selectAllToday}>
                  Selecionar todos
                </button>
              </div>
              {filteredToday.map(renderPendingRow)}
            </div>
          )}
          {filteredOverdue.length > 0 && (
            <div className="space-y-1.5 mt-3">
              <div className="flex items-center justify-between border-b border-destructive/20 pb-1.5 mb-1">
                <h3 className="text-xs font-bold text-destructive uppercase tracking-wider flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" /> ATRASADOS ({filteredOverdue.length})
                </h3>
                <button className="text-[10px] text-primary hover:underline" onClick={selectAllOverdue}>
                  Selecionar todos
                </button>
              </div>
              {filteredOverdue.map(renderPendingRow)}
            </div>
          )}
        </>
      );
    }
    return filteredPending.map(renderPendingRow);
  };

  return (
    <div className="mx-auto max-w-lg p-3 pb-36">
      {viewingAsWorker && (
        <div className="mb-3 rounded-md border border-warning/40 bg-warning/5 p-2">
          <p className="text-[11px] font-medium text-warning">
            Modo visualização: você está vendo a rota deste trabalhador. Nenhum pagamento,
            marcação ou estorno pode ser registrado aqui.
          </p>
        </div>
      )}

      {activeCashDate && (
        <div className="mb-3">
          <ActiveCashNotice
            activeCashDate={activeCashDate}
            currentDate={selectedDate}
            onBack={backToActiveCash}
          />
        </div>
      )}

      {/* Date navigation */}
      <div className="mb-3">
        <DateNavigator date={selectedDate} onChange={handleDateChange} origin="rota" />

        {/* Busca global da Rota: sempre visível, qualquer status do caixa */}
        <div className="mt-2 w-full">
          <label
            htmlFor="daily-route-client-search"
            className="mb-1 block text-[11px] font-medium text-muted-foreground"
          >
            Pesquisar cliente nesta data
          </label>
          <div className="relative w-full">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              id="daily-route-client-search"
              data-testid="daily-route-client-search"
              type="search"
              placeholder="Digite o nome do cliente..."
              value={clientSearch}
              onChange={(e) => setClientSearch(e.target.value)}
              className="w-full min-h-[40px] h-10 pl-8 text-sm border border-input"
            />
          </div>
        </div>




        {isReallyClosed && (
          <div className="mt-1.5 rounded-md bg-success/10 border border-success/30 p-2 text-center">
            <p className="text-xs font-medium text-success flex items-center justify-center gap-1">
              <Lock className="h-3 w-3" /> {getCloseOriginLabel(closeOrigin)}
            </p>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Somente visualização. Reabra para alterar.
            </p>
          </div>
        )}
        {isNotStarted && (
          <>
            <div className="mt-1.5 rounded-md bg-warning/10 border border-warning/30 p-2 text-center">
              <p className="text-xs font-medium text-warning flex items-center justify-center gap-1">
                <LockOpen className="h-3 w-3" /> Caixa não iniciado
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Você pode consultar a rota. Abra o caixa para registrar.
              </p>
            </div>
            <div className="mt-2">
              <OpenCashBanner cashDate={selectedDate} activeCashDate={activeCashDate} onOpened={async () => { await refreshActiveCash(); void fetchData({ silent: true }); }} />
            </div>
          </>
        )}
        {!isClosed && (
          <div className="mt-1.5 rounded-md bg-primary/5 border border-primary/20 p-1.5 text-center">
            <p className="text-[11px] font-medium text-primary flex items-center justify-center gap-1">
              <LockOpen className="h-3 w-3" /> Caixa aberto para registros
            </p>
          </div>
        )}
        <NoMovementHint
          date={selectedDate}
          hasMovement={pendingInstallments.length > 0 || paidGroups.length > 0 || notPaidMarks.length > 0 || newLoans.length > 0 || renewalEvents.length > 0}
          onChange={handleDateChange}
        />
      </div>

      {/* RESULTADOS DA BUSCA (todas as ações do cliente nesta data) */}
      {isSearching && (
        <div className="mb-4 rounded-lg border bg-card p-3 space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1">
            <Search className="h-3 w-3" /> Resultados nesta data
          </h2>
          {isReallyClosed && (
            <p className="text-[11px] text-muted-foreground italic">
              Dia fechado — resultados somente leitura, montados a partir do histórico congelado.
            </p>
          )}
          {isReallyClosed && snapshotVersion !== null && snapshotVersion < 2 && (
            <p className="text-[11px] text-warning">{INCOMPLETE_HISTORY_LABEL}</p>
          )}
          {searchGroups.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nenhum registro deste cliente nesta data.</p>
          ) : (
            searchGroups.map((g) => (
              <div key={safeKey("sg", g.clientId, g.clientName)} className="rounded-md border border-border p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold truncate">{g.clientName}</p>
                  <span className="text-[10px] text-muted-foreground">{g.results.length} registro(s)</span>
                </div>
                {g.results.map((r: RouteSearchResult) => (
                  <div key={r.key} className="rounded-md bg-muted/30 px-2 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium">{r.label}</span>
                      <div className="flex items-center gap-1.5">
                        {r.amount != null && r.amount > 0 && (
                          <span className={`text-xs font-bold tabular-nums ${r.status === "reversed" ? "text-muted-foreground line-through" : ""}`}>
                            {formatCurrency(r.amount)}
                          </span>
                        )}
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0 h-4">
                          {r.status === "pending" ? "Pendente" : r.status === "reversed" ? "Estornado" : "Realizado"}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-[11px] text-muted-foreground break-words">{r.description}</p>
                    {r.at && (
                      <p className="text-[10px] text-muted-foreground">
                        {format(new Date(r.at), "dd/MM/yyyy HH:mm")}
                      </p>
                    )}
                    <div className="flex items-center gap-2 mt-1">
                      {r.loanId && (
                        <button
                          type="button"
                          className="text-[11px] text-primary hover:underline"
                          onClick={() => navigate(`/loans/${r.loanId}`)}
                        >
                          Ver detalhes do empréstimo
                        </button>
                      )}
                      {r.clientId && (
                        <button
                          type="button"
                          className="text-[11px] text-primary hover:underline"
                          onClick={() => navigate(`/clients/${r.clientId}`)}
                        >
                          Histórico do cliente
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}

      {/* Painel de produção removido: indicadores unificados pelo bloco "Cobranças do dia" abaixo. */}



      {/* Últimos dias trabalhados (link discreto) */}
      <div className="mb-3 flex justify-end">
        <Button variant="link" size="sm" className="text-xs h-auto p-0" onClick={() => navigate("/daily-cash-history")}>
          Ver últimos dias trabalhados →
        </Button>
      </div>


      {/* Top summary — Cobranças do dia (fonte única) */}
      {(loading || summaryLoading) ? (
        <div className="mb-3 rounded-lg border bg-card p-3 space-y-2">
          <div className="h-4 w-full rounded bg-muted animate-pulse" />
          <div className="h-4 w-full rounded bg-muted animate-pulse" />
          <div className="h-5 w-2/3 rounded bg-muted animate-pulse" />
          <div className="h-3 w-1/2 rounded bg-muted animate-pulse" />
        </div>
      ) : (
        <div className="mb-3 rounded-lg border bg-card p-3 space-y-2">
          {dailySummary.hasError && (
            <div className="text-xs text-destructive font-medium">
              Não foi possível carregar os totais.
            </div>
          )}
          {dailySummary.historicalIncomplete && (
            <div className="text-[11px] text-warning font-medium">
              Fechado automaticamente — histórico antigo incompleto. Previsto, atrasado e falta receber
              não foram congelados neste dia.
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Previsto do dia</span>
            <span className="text-sm font-bold tabular-nums text-warning">{dailySummary.historicalIncomplete ? HISTORICAL_UNAVAILABLE_LABEL : formatCurrency(dailySummary.expectedToReceiveToday)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Recebido Hoje (total)</span>
            <span className="text-sm font-bold tabular-nums text-success">{formatCurrency(dailySummary.receivedToday)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Valor atrasado (dias anteriores)</span>
            <span className={`text-sm font-bold tabular-nums ${dailySummary.overdueAmount > 0 ? "text-destructive" : "text-muted-foreground"}`}>
              {dailySummary.historicalIncomplete ? HISTORICAL_UNAVAILABLE_LABEL : formatCurrency(dailySummary.overdueAmount)}
            </span>
          </div>
          <div className="flex items-center justify-between border-t border-border pt-2">
            <span className="text-xs font-bold">Falta Receber do dia</span>
            <span className={`text-base font-extrabold tabular-nums ${dailySummary.pendingToReceiveToday > 0 ? "text-destructive" : "text-muted-foreground"}`}>
              {dailySummary.historicalIncomplete ? HISTORICAL_UNAVAILABLE_LABEL : formatCurrency(dailySummary.pendingToReceiveToday)}
            </span>
          </div>

        </div>
      )}


      {loading ? (
        <div className="flex flex-col items-center py-12 gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Carregando rota...</p>
        </div>
      ) : (
        <>
          {isRefreshing && (
            <div className="mb-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
              <Loader2 className="h-3 w-3 animate-spin" /> Atualizando...
            </div>
          )}

          {/* PENDENTES */}
          <div className="space-y-2 mb-4">
            <h2 className="text-xs font-semibold text-foreground flex items-center gap-1 uppercase tracking-wider">
              <Clock className="h-3 w-3" /> Pendentes ({pendingInstallments.length})
            </h2>
            {isClosed && snapshotVersion !== null && snapshotVersion < 2 && (
              <p className="text-[11px] text-warning">
                Este dia foi fechado antes do histórico completo — a lista de clientes
                pendentes não foi congelada e não pode ser reconstruída.
              </p>
            )}
            {pendingInstallments.length === 0 ? (
              <div className="flex flex-col items-center py-6">
                <CheckCircle className="mb-2 h-8 w-8 text-success" />
                <p className="text-sm font-medium">Tudo tratado!</p>
              </div>
            ) : (
              <>
                {isClosed && (
                  <p className="text-[11px] text-muted-foreground italic">
                    {isNotStarted
                      ? "Consulta somente — abra o caixa para registrar pagamentos."
                      : "Somente visualização — reabra o caixa para registrar."}
                  </p>
                )}
                <div className="flex items-center gap-1.5">
                  {(["all", "overdue", "today"] as PendingFilter[]).map(f => (
                    <button
                      key={f}
                      onClick={() => setPendingFilter(f)}
                      className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${pendingFilter === f ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground border-border hover:bg-accent"}`}
                    >
                      {f === "all" ? `Todos (${pendingInstallments.length})` : f === "overdue" ? `Atrasados (${overdueItems.length})` : `Em dia (${todayItems.length})`}
                    </button>
                  ))}
                </div>

                {!isClosed && (
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                      <Checkbox
                        checked={filteredPending.length > 0 && filteredPending.every(i => selectedInstallmentIds.has(i.id))}
                        onCheckedChange={toggleSelectAll}
                        className="h-3.5 w-3.5"
                      />
                      Selecionar exibidos
                    </label>
                    {selectedInstallmentIds.size > 0 && (
                      <button className="text-[11px] text-muted-foreground hover:underline" onClick={() => setSelectedInstallmentIds(new Set())}>
                        Limpar ({selectedInstallmentIds.size})
                      </button>
                    )}
                  </div>
                )}

                {renderPendingSections()}
              </>
            )}
          </div>

          {/* PAGOS DO DIA */}
          {paidGroups.length > 0 && (
            <div className="space-y-1.5 mb-4">
              <h2 className="text-xs font-semibold text-success flex items-center gap-1 uppercase tracking-wider">
                <CheckCircle className="h-3 w-3" /> Pagos do Dia ({paidGroups.length})
              </h2>
              {paidGroups.map(renderPaidRow)}
            </div>
          )}

          {/* NÃO PAGOS DO DIA */}
          {notPaidMarks.length > 0 && (
            <div className="space-y-1.5 mb-4">
              <h2 className="text-xs font-semibold text-destructive flex items-center gap-1 uppercase tracking-wider">
                <XCircle className="h-3 w-3" /> Não Pagos do Dia ({notPaidMarks.length})
              </h2>
              {notPaidMarks.map(renderNotPaidRow)}
            </div>
          )}

          {/* PRÓXIMAS COBRANÇAS (Mensais / Data Fixa) */}
          <UpcomingRemindersSection workerId={effectiveWorkerId} adminId={effectiveAdminId} />

          {/* MULTAS PENDENTES */}
          {pendingPenalties.length > 0 && (
            <div className="space-y-1.5 mb-4">
              <h2 className="text-xs font-semibold text-amber-600 flex items-center gap-1 uppercase tracking-wider">
                <AlertTriangle className="h-3 w-3" /> Multas Pendentes ({pendingPenalties.length})
              </h2>
              {pendingPenalties.map((p) => (
                <div key={safeKey("penalty", p.id, p.loan_id, p.created_at)} className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => navigate(`/loans/${p.loan_id}`)}
                        className="font-semibold text-sm truncate block text-left hover:underline"
                      >
                        {p.clientName}
                      </button>
                      <p className="text-[10px] text-muted-foreground">
                        Aplicada em {format(new Date(p.created_at), "dd/MM/yyyy")}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-amber-600 tabular-nums">{formatCurrency(p.amount)}</span>
                      <Badge variant="outline" className="text-[9px] px-1.5 py-0 h-4 border-amber-500/50 text-amber-600">Pendente</Badge>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* NOVOS EMPRÉSTIMOS */}
          {newLoans.filter(r => !r.renewed_from_loan_id).length > 0 && (
            <Collapsible className="mb-4">
              <CollapsibleTrigger asChild>
                <button className="flex items-center gap-1 text-xs font-semibold text-success uppercase tracking-wider w-full">
                  <Plus className="h-3 w-3" /> Novos Empréstimos do Dia ({newLoans.filter(r => !r.renewed_from_loan_id).length})
                  <ChevronDown className="ml-auto h-3.5 w-3.5" />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 space-y-2">
                {newLoans.filter(r => !r.renewed_from_loan_id).map(r => {
                  const paymentLabel = r.payment_type === "daily" ? "Diário" : r.payment_type === "weekly" ? "Semanal" : r.payment_type === "monthly" ? "Mensal" : r.payment_type;
                  return (
                    <div key={safeKey("loan", r.id, r.renewed_from_loan_id || "new")} className="rounded-lg border border-success/30 bg-card p-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-semibold text-sm">{r.clients?.name || "Cliente"}</p>
                          <p className="text-xs text-muted-foreground">
                            {r.installment_count}x de {formatCurrency(Number(r.total_amount) / r.installment_count)} • {paymentLabel}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-bold text-success">{formatCurrency(Number(r.amount))}</p>
                          <Badge className="text-[9px] px-1.5 py-0 h-3.5 bg-success/10 text-success">Novo</Badge>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CollapsibleContent>
            </Collapsible>
          )}

          {/* RENOVAÇÕES DO DIA */}
          {newLoans.filter(r => !!r.renewed_from_loan_id).length > 0 && (
            <Collapsible className="mb-4">
              <CollapsibleTrigger asChild>
                <button className="flex items-center gap-1 text-xs font-semibold text-primary uppercase tracking-wider w-full">
                  <RefreshCw className="h-3 w-3" /> Renovações do Dia ({newLoans.filter(r => !!r.renewed_from_loan_id).length})
                  <ChevronDown className="ml-auto h-3.5 w-3.5" />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 space-y-2">
                {newLoans.filter(r => !!r.renewed_from_loan_id).map(r => {
                  const paymentLabel = r.payment_type === "daily" ? "Diário" : r.payment_type === "weekly" ? "Semanal" : r.payment_type === "monthly" ? "Mensal" : r.payment_type;
                  // Valores do card: exclusivamente o metadata congelado do evento.
                  const renewEvt = renewalEvents.find((e) => e.event_type === "renovacao" && e.loan_id === r.id);
                  const card = buildRenewalCardValues(renewEvt, r);
                  return (
                    <div key={safeKey("loan", r.id, r.renewed_from_loan_id || "new")} className="rounded-lg border border-primary/30 bg-card p-3">
                      <div className="flex items-center justify-between mb-1.5">
                        <p className="font-semibold text-sm">{r.clients?.name || "Cliente"}</p>
                        <Badge className="text-[9px] px-1.5 py-0 h-3.5 bg-primary/10 text-primary">Renovação</Badge>
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-xs">
                        {card.paid > 0 && (
                          <div className="flex justify-between col-span-2">
                            <span className="text-muted-foreground">Pago na renovação:</span>
                            <span className="font-semibold text-success">{formatCurrency(card.paid)}</span>
                          </div>
                        )}
                        {card.faltava > 0 && (
                          <div className="flex justify-between col-span-2">
                            <span className="text-muted-foreground">Faltava quitar:</span>
                            <span className="font-semibold">{formatCurrency(card.faltava)}</span>
                          </div>
                        )}
                        <div className="flex justify-between col-span-2">
                          <span className="text-muted-foreground">Novo empréstimo:</span>
                          <span className="font-semibold">{formatCurrency(card.newAmount)} ({r.installment_count}x • {paymentLabel})</span>
                        </div>
                        <div className="flex justify-between col-span-2 border-t pt-1 mt-1">
                          <span className="font-medium">Liberado ao cliente:</span>
                          <span className="font-bold text-primary">{formatCurrency(card.released)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </CollapsibleContent>
            </Collapsible>
          )}

          {isClosed ? (
            (isAdmin || isSuperAdmin) ? (
              <Button onClick={() => navigate(`/caixa?date=${selectedDate}`)} className="w-full mt-4" variant="outline" size="sm">
                <LockOpen className="mr-2 h-4 w-4" /> Ir para Caixa do Dia
              </Button>
            ) : (
              <div className="mt-4 space-y-2">
                <p className="text-center text-xs text-muted-foreground">
                  Caixa fechado. Vá para o Caixa do Dia para solicitar a reabertura ao administrador.
                </p>
                <Button onClick={() => navigate(`/caixa?date=${selectedDate}`)} variant="outline" size="sm" className="w-full">
                  <LockOpen className="mr-2 h-4 w-4" /> Ir para Caixa do Dia
                </Button>
              </div>
            )
          ) : (
            <Button onClick={() => navigate(`/caixa?date=${selectedDate}`)} className="w-full mt-4" variant="default" size="sm">
              <Lock className="mr-2 h-4 w-4" /> Ir para Caixa do Dia
            </Button>
          )}

          <Button
            onClick={() => navigate(`/daily-report?date=${selectedDate}`)}
            variant="outline"
            size="sm"
            className="w-full mt-2"
          >
            Ver Relatório do Dia
          </Button>


        </>
      )}

      {/* Batch not-paid floating bar */}
      {selectedInstallmentIds.size > 0 && !isClosed && (
        <div className="fixed bottom-20 left-0 right-0 z-40 flex items-center justify-center gap-2 px-4">
          <div className="flex items-center gap-2 rounded-xl border bg-card shadow-lg px-4 py-2.5 max-w-lg w-full">
            <Dialog open={batchPayDialogOpen} onOpenChange={(o) => { if (!batchPaying) setBatchPayDialogOpen(o); }}>
              <DialogTrigger asChild>
                <Button type="button" size="sm" className="flex-1 bg-success text-success-foreground hover:bg-success/90" disabled={batchPaying}>
                  <CheckCircle className="mr-1.5 h-4 w-4" /> Pagou ({selectedInstallmentIds.size})
                </Button>
              </DialogTrigger>
              <DialogContent onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader><DialogTitle>Registrar pagamento em lote</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    Será registrada <strong>1 parcela</strong> de cada cliente selecionado (sem multa).
                  </p>
                  <div className="rounded-lg border p-3 text-sm space-y-1">
                    <div className="flex justify-between"><span>Clientes</span><strong>{batchPaySelection.length}</strong></div>
                    <div className="flex justify-between"><span>Valor total</span><strong>{formatCurrency(batchPayTotal)}</strong></div>
                  </div>
                  <Button onClick={handleBatchPay} className="w-full bg-success text-success-foreground hover:bg-success/90" disabled={batchPaying || batchPaySelection.length === 0}>
                    {batchPaying ? "Registrando..." : `Confirmar Pagou (${batchPaySelection.length})`}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            <Dialog open={batchNotPaidDialogOpen} onOpenChange={(o) => { setBatchNotPaidDialogOpen(o); if (!o) { setBatchNotPaidObs(""); setShowBatchNotPaidObs(false); setBatchNotPaidReason("Não encontrado"); } }}>
              <DialogTrigger asChild>
                <Button type="button" size="sm" variant="destructive" className="flex-1" disabled={batchPaying}>
                  <XCircle className="mr-1.5 h-4 w-4" /> Não pagou ({selectedInstallmentIds.size})
                </Button>
              </DialogTrigger>
              <DialogContent onOpenAutoFocus={(e) => e.preventDefault()}>
                <DialogHeader><DialogTitle>Marcar {selectedInstallmentIds.size} como Não Pagou</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">
                    {selectedInstallmentIds.size} parcela(s) selecionada(s).
                  </p>
                  <div>
                    <Label>Motivo</Label>
                    <Select value={batchNotPaidReason} onValueChange={setBatchNotPaidReason}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {NOT_PAID_REASONS.map((r) => (
                          <SelectItem key={r} value={r}>{r}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {showBatchNotPaidObs ? (
                    <div>
                      <Label>Observação (opcional)</Label>
                      <Textarea placeholder="Ex: Dia de chuva..." value={batchNotPaidObs} onChange={(e) => setBatchNotPaidObs(e.target.value)} />
                    </div>
                  ) : (
                    <button type="button" className="text-sm text-primary hover:underline" onClick={() => setShowBatchNotPaidObs(true)}>
                      + adicionar observação
                    </button>
                  )}
                  <Button onClick={handleBatchNotPaid} variant="destructive" className="w-full" disabled={isSubmitting}>
                    {isSubmitting ? "Salvando..." : `Confirmar Não Pagou (${selectedInstallmentIds.size})`}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            <Button size="sm" variant="ghost" disabled={batchPaying} onClick={() => setSelectedInstallmentIds(new Set())}>
              Limpar seleção
            </Button>
          </div>
        </div>
      )}

      {/* ESTORNOS DO DIA */}
      {reversedEvents.length > 0 && (
        <Collapsible className="mt-4 mb-4">
          <CollapsibleTrigger asChild>
            <button className="flex items-center gap-1 text-xs font-semibold text-muted-foreground uppercase tracking-wider w-full">
              <Lock className="h-3 w-3" /> Estornos do dia ({reversedEvents.length})
              <ChevronDown className="ml-auto h-3.5 w-3.5" />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-1.5">
            {reversedEvents.map((ev) => {
              const valor = Number(ev.amount_in) || Number(ev.amount_out) || 0;
              return (
                <div key={safeKey("reversed", ev.id, ev.event_type)} className="rounded-lg border border-border bg-muted/30 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-muted-foreground">{getEventTypeLabel(ev.event_type)}</p>
                      {ev.observation && <p className="text-[10px] text-muted-foreground truncate max-w-[220px]">{ev.observation}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      {valor > 0 && (
                        <span className="text-xs font-bold tabular-nums text-muted-foreground line-through">
                          {formatCurrency(valor)}
                        </span>
                      )}
                      <Badge variant="outline" className="text-[9px] px-1.5 py-0 h-4">Estornado</Badge>
                    </div>
                  </div>
                </div>
              );
            })}
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* FAB */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className="fixed bottom-20 right-3 z-50 flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 transition-colors"
            aria-label="Novo Empréstimo"
          >
            <Plus className="h-6 w-6" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="mb-2">
          <DropdownMenuItem onClick={() => navigate(`/new-loan?date=${selectedDate}`)}>
            Cliente existente
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate(`/new-loan?new_client=true&date=${selectedDate}`)}>
            Cadastrar novo cliente
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
