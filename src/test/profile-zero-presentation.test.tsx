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
  it("contrato inicial encerrado permanece acompanhado e não é operação do mês de ativação", () => {
    const d = zeroUiFixture(); d.loans[0].status = "paid";
    const p = buildClientContractsProfile(d);
    expect(p.settled).toBe(1);
    expect(p.cycles[0].loanIds).toEqual([d.loans[0].id]);
    expect(filterContractsByPeriod(p, { from: "2026-01-01", to: "2026-01-31" }).cycles).toEqual([]);
  });
});