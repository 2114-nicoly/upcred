import { describe, expect, it } from "vitest";
import { buildClientFinancialProfile as financial } from "@/lib/client-financial-profile";
import { buildClientPaymentProfile as payments } from "@/lib/client-payment-profile";
import { buildClientContractsProfile as contracts } from "@/lib/client-contracts-profile";
import type { ClientProfileData } from "@/lib/client-profile-data";

const loan = (id: string, extra: Record<string, any> = {}) => ({ id, client_id: "c", admin_id: "a", worker_id: "w",
  amount: 100, total_amount: 120, remaining_balance: 100, status: "open", payment_type: "weekly",
  loan_date: "2025-12-01", created_at: "2025-12-01T12:00:00Z", ...extra });
const pay = (id: string, loan_id: string, cash_date: string, amount_in: number) => ({ id, client_id: "c", admin_id: "a",
  worker_id: "w", loan_id, event_type: "pagamento", cash_date, created_at: cash_date + "T16:00:00Z", amount_in, metadata: {} });
const fixture = (): ClientProfileData => ({ clientId: "c",
  loans: [loan("tracked", { remaining_balance: 80 }), loan("closed", { status: "paid", remaining_balance: 0 }),
    loan("new", { loan_date: "2026-02-01", created_at: "2026-02-01T12:00:00Z" })],
  events: [pay("old-tracked", "tracked", "2025-12-10", 20), pay("old-closed", "closed", "2025-12-10", 120),
    pay("retro", "new", "2026-01-15", 10)],
  installments: [], renegotiations: [],
  profileZero: { activation: { id: "z", admin_id: "a", financial_date: "2026-01-20", activated_at: "2026-01-20T12:00:00Z",
    source_frontier: { loan_ids: ["tracked", "closed"], event_states: [], renegotiation_ids: [] } },
    snapshots: [{ activation_id: "z", admin_id: "a", worker_id: "w", client_id: "c", loan_id: "tracked",
      initial_condition: { loan: {}, financial_base: {}, installments: [], payment_evidence: [],
        initial_principal_remaining: null, initial_interest_remaining: null, calendar_basis: "current_at_activation" } }] },
});

describe("Marco Zero como seleção inicial de contratos", () => {
  it("usa todo o histórico dos selecionados, ignora encerrados antes e inclui novos e retroativos", () => {
    const d = fixture();
    expect(financial(d).totalRecebido.value).toBe(30);
    expect(financial(d).capitalTotal.value).toBe(200);
    expect(contracts(d).cycles.flatMap(c => c.loanIds).sort()).toEqual(["new", "tracked"]);
    expect(financial(d, undefined, { from: "2025-12-01", to: "2025-12-31" }).totalRecebido.value).toBe(20);
  });
  it("contrato selecionado continua após quitação e sem ele o caminho antigo vê tudo", () => {
    const d = fixture(); d.loans[0] = { ...d.loans[0], status: "paid", remaining_balance: 0 };
    expect(contracts(d).cycles.flatMap(c => c.loanIds)).toContain("tracked");
    expect(financial({ ...d, profileZero: undefined }).totalRecebido.value).toBe(150);
    expect(payments(d)).toBeTruthy();
  });
});
