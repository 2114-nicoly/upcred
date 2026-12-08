import { describe, expect, it } from "vitest";
import { buildClientFinancialProfile as financial } from "@/lib/client-financial-profile";
import { buildClientPaymentProfile as payments } from "@/lib/client-payment-profile";
import { buildClientContractsProfile as contracts } from "@/lib/client-contracts-profile";
import { zeroUiFixture, uiReceipt } from "./fixtures/profile-zero-ui";
import { behavioralPresentation } from "@/lib/profile-zero-presentation";
import { validZeroDay } from "@/lib/client-profile-zero";

describe("auditoria final — regressões analíticas", () => {
  it("estorno inicial até o corte não fabrica recebimento negativo no mês de implantação", () => {
    const d = zeroUiFixture(); d.events[0] = { ...d.events[0], reversed_at: "2026-01-15T12:00:00Z" };
    d.events.push(uiReceipt("later", "2026-01-16", 10));
    const p = financial(d, undefined, { from: "2026-01-01", to: "2026-01-31" });
    expect(p.totalRecebido.value).toBe(10);
    expect(p.jurosRecebidos.value).toBe(1.67);
    expect(p.capitalRecuperado.value).toBe(8.33);
  });
  it("estorno inicial não vira movimento negativo em período posterior", () => {
    const d = zeroUiFixture(); d.events[0] = { ...d.events[0], reversed_at: "2026-02-15T12:00:00Z" };
    d.events.push(uiReceipt("later", "2026-02-16", 10));
    expect(financial(d, undefined, { from: "2026-02-01", to: "2026-02-28" }).totalRecebido.value).toBe(10);
  });
  it("base inicial desconhecida não esconde recebimentos posteriores comprovados no período", () => {
    const d = zeroUiFixture(), s = d.profileZero?.snapshots[0]; if (!s) throw new Error("Fixture");
    Object.assign(s.initial_condition.financial_base, { regular_cash_received: null, interest_received: null, capital_recovered: null });
    s.initial_condition.initial_principal_remaining = null;
    s.initial_condition.initial_interest_remaining = null;
    d.events.push(uiReceipt("cash", "2026-02-02", 10));
    expect(financial(d, undefined, { from: "2026-02-01", to: "2026-02-28" }).totalRecebido.value).toBe(10);
  });
  it("filtro de calendário rejeita 30 de fevereiro e aceita ano bissexto", () => {
    expect(validZeroDay("2026-02-30")).toBe(false);
    expect(validZeroDay("2028-02-29")).toBe(true);
  });
});