import { describe, expect, it } from "vitest";
import { buildClientFinancialProfile } from "@/lib/client-financial-profile";
import { buildClientPaymentProfile } from "@/lib/client-payment-profile";
import { profileEventsAt } from "@/lib/profile-event-time";
import type { ClientProfileData } from "@/lib/client-profile-data";

const period = { from: "2026-01-01", to: "2026-01-31" };
const fixture = (reversed_at: string, cash_date = "2026-01-10"): ClientProfileData => ({
  clientId: "c", renegotiations: [],
  loans: [{ id: "l", client_id: "c", amount: 100, total_amount: 120.01, remaining_balance: 120.01, status: "open", payment_type: "weekly", loan_date: "2025-12-01", created_at: "2025-12-01" }],
  installments: [{ id: "i", loan_id: "l", amount: 120.01, paid_amount: 0, status: "pending", is_penalty: false, due_date: "2026-01-10" }],
  events: [{ id: "e", client_id: "c", loan_id: "l", event_type: "pagamento", amount_in: 120.01, cash_date, reversed_at,
    metadata: { affected_installments: [{ installment_id: "i", amount_applied: 120.01, status_after: "paid" }] } }],
});

describe("estornos temporais compartilhados no Perfil Financeiro", () => {
  it.each(["2025-12-31T12:00:00Z", "2026-01-20T12:00:00Z", "2026-01-31T23:59:00Z"])("estorno até a data final (%s) exclui recebimento, juros, capital e quitação", (date) => {
    const data = fixture(date);
    const f = buildClientFinancialProfile(data, undefined, period);
    const p = buildClientPaymentProfile(data, undefined, period);
    expect(f.totalRecebido.value).toBe(0);
    expect(f.jurosRecebidos.value).toBe(0);
    expect(f.capitalRecuperado.value).toBe(0);
    expect(p.paidOnTime).toBe(0);
    expect(p.overdueOpen.amount).toBe(120.01);
  });
  it("estorno posterior preserva recebimento e divisão de centavos na data histórica", () => {
    const data = fixture("2026-02-10T12:00:00Z");
    const f = buildClientFinancialProfile(data, undefined, period);
    const p = buildClientPaymentProfile(data, undefined, period);
    expect(f.totalRecebido.value).toBe(120.01);
    expect(f.jurosRecebidos.value).toBe(20.01);
    expect(f.capitalRecuperado.value).toBe(100);
    expect(f.saldoDevedor.value).toBe(120.01);
    expect(p.paidOnTime).toBe(1);
    expect(p.overdueOpen.amount).toBe(0);
    expect(data.events[0].reversed_at).toBe("2026-02-10T12:00:00Z");
  });
  it("histórico completo e situação atual continuam excluindo pagamentos estornados", () => {
    const data = fixture("2026-02-10T12:00:00Z");
    expect(buildClientFinancialProfile(data).totalRecebido.value).toBe(0);
    expect(buildClientFinancialProfile(data).jurosRecebidos.value).toBe(0);
    expect(buildClientPaymentProfile(data).paidOnTime).toBe(0);
    expect(profileEventsAt(data.events)).toHaveLength(0);
  });
  it("estorno durante o período de um pagamento anterior não cria recebimento negativo", () => {
    const f = buildClientFinancialProfile(fixture("2026-01-20T12:00:00Z", "2025-12-20"), undefined, period);
    expect(f.totalRecebido.value).toBe(0);
    expect(f.jurosRecebidos.value).toBe(0);
    expect(f.capitalRecuperado.value).toBe(0);
  });
  it("estorno anterior também muda a alocação de juros do pagamento válido seguinte", () => {
    const data = fixture("2026-01-20T12:00:00Z", "2025-12-20");
    data.events.push({ id: "valid", client_id: "c", loan_id: "l", event_type: "pagamento", amount_in: 30.01, cash_date: "2026-01-25" });
    const f = buildClientFinancialProfile(data, ["l"], period);
    expect(f.totalRecebido.value).toBe(30.01);
    expect(f.jurosRecebidos.value).toBe(20.01);
    expect(f.capitalRecuperado.value).toBe(10);
  });
});