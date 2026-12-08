import type { ClientProfileData } from "@/lib/client-profile-data";

export const clientId = "11111111-1111-4111-8111-111111111111";
export const adminId = "22222222-2222-4222-8222-222222222222";
export const workerId = "33333333-3333-4333-8333-333333333333";
export const loanId = "44444444-4444-4444-8444-444444444444";
export function zeroUiFixture(): ClientProfileData {
  const loan = { id: loanId, client_id: clientId, admin_id: adminId, worker_id: workerId,
    amount: 100, total_amount: 120, remaining_balance: 100, status: "open", payment_type: "weekly",
    loan_date: "2025-12-01", created_at: "2025-12-01T12:00:00Z" };
  const before = { id: "before", client_id: clientId, loan_id: loanId, event_type: "pagamento",
    amount_in: 20, cash_date: "2026-01-01", created_at: "2026-01-01T10:00:00Z" };
  return { clientId, loans: [loan, { ...loan, id: "old", loan_date: "2025-01-01", status: "paid", remaining_balance: 0 }],
    events: [before], installments: [], renegotiations: [], profileZero: {
      activation: { id: "zero", admin_id: adminId, activated_at: "2026-01-01T12:00:00Z", financial_date: "2026-01-01",
        source_frontier: { loan_ids: [loanId, "old"], event_states: [{ id: "before" }], renegotiation_ids: [] } },
      snapshots: [{ activation_id: "zero", admin_id: adminId, worker_id: workerId, client_id: clientId, loan_id: loanId,
        initial_condition: { loan, calendar_basis: "current_at_activation", initial_principal_remaining: 100, initial_interest_remaining: 0,
          financial_base: { reconciled: true, contractual_principal: 100, contracted_interest: 20, contractual_total: 120,
            regular_cash_received: 20, interest_received: 20, capital_recovered: 0, remaining_balance: 100, cash_evidence: "proven" },
          payment_evidence: [before], installments: [
            { id: "prior", due_date: "2025-12-28", amount: 60, paid_amount: 20, status: "partial",
              analytical_money: { amount: 60, paid_amount: 20, remaining_amount: 40 } },
            { id: "next", due_date: "2026-01-02", amount: 60, paid_amount: 0, status: "pending", confirmed_advance_amount: 0,
              analytical_money: { amount: 60, paid_amount: 0, remaining_amount: 60 } },
          ] } }],
    } };
}
export function uiReceipt(id: string, cash_date: string, amount_in: number) {
  return { id, client_id: clientId, admin_id: adminId, worker_id: workerId, loan_id: loanId,
    event_type: "pagamento", cash_date, created_at: `${cash_date}T16:00:00Z`, amount_in };
}