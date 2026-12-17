import type { ClientFinancialProfile } from "@/lib/client-financial-profile";

/** Presentation only: uses accumulated indicators, never period receipts. */
export function resolveInterestComparison(p: ClientFinancialProfile) {
  const capital = p.capitalReferencia ?? p.capitalTotal;
  const interest = p.jurosRecebidos;
  if (capital.status !== "completo" || capital.value === null || !Number.isFinite(capital.value) || capital.value <= 0) return null;
  const minimum = interest.status === "parcial";
  const received = interest.status === "completo" ? interest.value : minimum ? interest.min : null;
  if (received == null || !Number.isFinite(received) || received < 0) return null;
  const scale = Math.max(capital.value, received);
  return {
    capital: capital.value,
    interest: received,
    minimum,
    capitalWidth: capital.value / scale * 100,
    interestWidth: received / scale * 100,
    excess: Math.max(0, Math.round((received - capital.value) * 100) / 100),
  };
}