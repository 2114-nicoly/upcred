import type { ClientProfileData } from "./client-profile-data";
import type { PaymentProfile } from "./client-payment-profile";
import { prepareProfileZero, validZeroDay, zeroDay } from "./client-profile-zero";

export interface ProfileTrackingDates {
  registered: string | null;
  firstRegisteredLoan: string | null;
  trackingStart: string | null;
  firstTrackedLoan: string | null;
}
const date = (v: unknown) => validZeroDay(zeroDay(v)) ? zeroDay(v) : null;
const first = (values: (string | null)[]) => values.filter((v): v is string => v !== null).sort()[0] ?? null;

/** Informative source dates only; never dates assigned to old financial amounts. */
export function profileTrackingDates(data: ClientProfileData, registered?: string): ProfileTrackingDates {
  const firstRegisteredLoan = first(data.loans.map(l => date(l.loan_date)));
  if (!data.profileZero) return { registered: date(registered), firstRegisteredLoan, trackingStart: null, firstTrackedLoan: null };
  const z = prepareProfileZero(data);
  const firstTrackedLoan = first(z.loans.map(l => date(z.initial.get(l.id)?.initial_condition.loan.loan_date ?? l.loan_date)));
  const firstNew = first(z.loans.map(l => date(l.loan_date)));
  return { registered: date(registered), firstRegisteredLoan, firstTrackedLoan,
    trackingStart: z.snapshots.length ? z.activation.financial_date : firstNew ? (firstNew < z.activation.financial_date ? z.activation.financial_date : firstNew) : null };
}

/** Counts only supplied independent assessments, never the live installment state. */
export function behavioralPresentation(p: PaymentProfile) {
  const b = p.behavioral;
  if (!b) return null;
  const known = b.assessments.filter(a => a.confidence === "completo" && a.state !== "nao_encerrada");
  const awaiting = b.evaluatedClosed === 0 && b.unknownClosed === 0 && !b.coverageUnknown;
  return {
    awaiting,
    unavailable: b.confidence === "indisponivel" && !awaiting,
    denominator: b.evaluatedClosed,
    missed: b.partialAtDue + b.missedAtDue,
    recovered: known.filter(a => a.state !== "nao_encerrada" && a.state !== "cumprida_no_prazo" && a.recoveredOn).length,
    anticipated: known.filter(a => (a.anticipated ?? 0) > 0).length,
    missingAtDue: known.reduce((sum, a) => sum + Math.round((a.missingAtDue ?? 0) * 100), 0) / 100,
  };
}