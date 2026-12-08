import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { buildClientFinancialProfile } from "@/lib/client-financial-profile";
import { buildClientPaymentProfile } from "@/lib/client-payment-profile";
import { buildClientContractsProfile, filterContractsByPeriod } from "@/lib/client-contracts-profile";
import { behavioralPresentation, profileTrackingDates } from "@/lib/profile-zero-presentation";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";
import PaymentProfileView from "@/components/financial-profile/PaymentProfileView";
import { zeroUiFixture, uiReceipt } from "./fixtures/profile-zero-ui";

describe("apresentação do acompanhamento, sem alterações financeiras", () => {
  it("datas registradas e acompanhadas não atribuem a ativação ao contrato antigo", () => {
    expect(profileTrackingDates(zeroUiFixture(), "2024-10-03T12:00:00Z")).toEqual({
      registered: "2024-10-03", firstRegisteredLoan: "2025-01-01", trackingStart: "2026-01-01", firstTrackedLoan: "2025-12-01",
    });
  });
  it("sem ativação conserva o caminho antigo e não inventa início de acompanhamento", () => {
    const d = zeroUiFixture(); delete d.profileZero;
    expect(behavioralPresentation(buildClientPaymentProfile(d))).toBeNull();
    expect(profileTrackingDates(d).trackingStart).toBeNull();
    expect(buildClientContractsProfile(d).cycles.flatMap(c => c.loanIds)).toContain("old");
  });
  it("zero vencimentos avaliados aguarda avaliação; dados desconhecidos não são zero avaliações comprovadas", () => {
    const d = zeroUiFixture(); const s = d.profileZero?.snapshots[0];
    if (!s) throw new Error("Fotografia ausente");
    s.initial_condition.installments = [];
    expect(behavioralPresentation(buildClientPaymentProfile(d))?.awaiting).toBe(true);
    s.initial_condition.installments = [{ id: "missing", due_date: "2026-01-02", amount: 60 }];
    s.initial_condition.calendar_basis = "unproven";
    expect(behavioralPresentation(buildClientPaymentProfile(d))?.awaiting).toBe(false);
  });
  it("parcial recuperada continua atraso no denominador, sem contar duas vezes", () => {
    const d = zeroUiFixture(); d.events.push(uiReceipt("partial", "2026-01-02", 25), uiReceipt("recovery", "2026-01-03", 75));
    const p = buildClientPaymentProfile(d);
    expect(behavioralPresentation(p)).toMatchObject({ denominator: 1, missed: 1, recovered: 1, missingAtDue: 35 });
    expect(p.punctuality.value).toBe(0);
    render(<PaymentProfileView profile={p} />);
    expect(screen.getByTestId("p-partial").textContent).toBe("1");
    expect(screen.getByTestId("p-late").textContent).toBe("1");
    expect(screen.getByTestId("p-missing-due").textContent?.replace(/\s/g, "")).toBe("R$35,00");
  });
  it("antecipação comprovada aparece independentemente de parcela operacional", () => {
    const d = zeroUiFixture(); d.events.push(uiReceipt("advance", "2026-01-01", 100));
    expect(behavioralPresentation(buildClientPaymentProfile(d))?.anticipated).toBe(1);
    expect(d.installments).toEqual([]);
  });
  it("período apresenta recebimento posterior separado da fotografia inicial", () => {
    const d = zeroUiFixture(); d.events.push(uiReceipt("after", "2026-01-02", 10));
    const p = buildClientFinancialProfile(d, undefined, { from: "2026-01-01", to: "2026-01-31" });
    render(<FinancialProfileView profile={p} accumulatedProfile={buildClientFinancialProfile(d)} periodLabel="01/01/2026 a 31/01/2026" />);
    expect(p.totalRecebido.value).toBe(10);
    expect(p.zeroBaseline?.regular_cash_received.value).toBe(20);
    expect(screen.getByTestId("m-totalRecebido").textContent?.replace(/\s/g, "")).toBe("R$10,00");
    expect(screen.getByTestId("baseline-regular_cash_received").textContent?.replace(/\s/g, "")).toBe("R$20,00");
  });
  it("contrato inicial encerrado permanece acompanhado e não é operação do mês de ativação", () => {
    const d = zeroUiFixture(); d.loans[0].status = "paid";
    const p = buildClientContractsProfile(d);
    expect(p.settled).toBe(1);
    expect(p.cycles[0].loanIds).toEqual([d.loans[0].id]);
    expect(filterContractsByPeriod(p, { from: "2026-01-01", to: "2026-01-31" }).cycles).toEqual([]);
  });
});