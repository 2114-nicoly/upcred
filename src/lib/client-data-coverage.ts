/**
 * Cobertura do histórico financeiro de um cliente/ciclo (somente leitura).
 * Calculada por cliente a partir dos próprios registros: nunca usa uma data
 * global nem presume que tudo após a primeira data está completo.
 */
import type { ClientProfileData } from "@/lib/client-profile-data";

export interface DataCoverage {
  firstLoanDate: string | null;
  importDate: string | null;
  importedLoans: number;
  /** Data a partir da qual todo pagamento registrado traz detalhe por parcela. */
  detailedSince: string | null;
  /** Pagamentos sem divisão entre juros e capital. */
  prepaidImportedLoans: number;
  undetailedEvents: number;
  installmentOnlyLoans: number;
  unlinkedPayments: number;
}

const day = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

export function computeDataCoverage(data: ClientProfileData, loanIds?: string[]): DataCoverage {
  const scope = loanIds ? new Set(loanIds) : null;
  const loans = data.loans.filter((l) => !scope || scope.has(l.id));
  const ids = new Set(loans.map((l) => l.id));
  const loanDates = loans.map((l) => day(l.loan_date) ?? day(l.created_at)).filter(Boolean).sort() as string[];
  const imported = loans.filter((l) => l.is_imported_ongoing);
  const importDates = imported.map((l) => day(l.created_at)).filter(Boolean).sort() as string[];

  const all = data.events.filter((e) => e.event_type === "pagamento" && !e.reversed_at);
  const unlinkedPayments = scope ? 0 : all.filter((e) => !e.loan_id || !data.loans.some((l) => l.id === e.loan_id)).length;
  const pays = all.filter((e) => e.loan_id && ids.has(e.loan_id))
    .map((e) => ({ date: day(e.cash_date) ?? day(e.created_at), detailed: Array.isArray(e.metadata?.affected_installments) }))
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const undetailed = pays.filter((p) => !p.detailed || !p.date);
  const lastBad = undetailed.length ? undetailed[undetailed.length - 1].date : null;
  const good = pays.filter((p) => p.detailed && p.date && (!lastBad || p.date > lastBad));
  let detailedSince = good.length && !(undetailed.some((p) => !p.date)) ? good[0].date : null;
  // Pagamentos anteriores à importação não estão no app: o detalhe só pode começar nela.
  const lastImport = importDates[importDates.length - 1];
  if (detailedSince && lastImport && detailedSince < lastImport) detailedSince = lastImport;

  const withEvents = new Set(all.map((e) => e.loan_id));
  const installmentOnlyLoans = loans.filter((l) => !l.is_imported_ongoing && !withEvents.has(l.id)
    && data.installments.some((i) => i.loan_id === l.id && !i.is_penalty && Number(i.paid_amount) > 0)).length;

  return {
    firstLoanDate: loanDates[0] ?? null,
    importDate: importDates[0] ?? null,
    importedLoans: imported.length,
    detailedSince,
    prepaidImportedLoans: imported.filter((l) => Number(l.amount_already_paid) > 0).length,
    undetailedEvents: undetailed.length,
    installmentOnlyLoans,
    unlinkedPayments,
  };
}
