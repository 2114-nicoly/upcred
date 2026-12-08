import { describe, expect, it } from "vitest";
import { interestPerHundred } from "@/components/financial-profile/FinancialProfileView";
import type { ClientFinancialProfile, Indicator } from "@/lib/client-financial-profile";

const ind = (value: number | null, status: Indicator["status"] = "completo", min?: number): Indicator => ({ value, status, notes: [], ...(min === undefined ? {} : { min }) });
const profile = (overrides: Partial<ClientFinancialProfile> = {}): ClientFinancialProfile => ({
  clientId: "cliente", capitalOriginal: ind(1000), capitalAdicional: ind(0), capitalTotal: ind(1000),
  capitalRecuperado: ind(500), jurosRecebidos: ind(200), multasRecebidas: ind(0, "parcial"),
  totalRecebido: ind(700), saldoDevedor: ind(700), percentualJuros: ind(20), ...overrides,
});

describe("interpretação dos juros a cada R$ 100, sem recalcular o perfil", () => {
  it("usa o percentual exato já calculado", () => {
    expect(interestPerHundred(profile())).toEqual({ value: 20, minimum: false });
  });
  it("mantém percentuais acima de 100", () => {
    expect(interestPerHundred(profile({ percentualJuros: ind(150.55) }))).toEqual({ value: 150.55, minimum: false });
  });
  it("identifica o mínimo comprovado sem apresentá-lo como exato", () => {
    expect(interestPerHundred(profile({ jurosRecebidos: ind(100, "parcial", 150.5), percentualJuros: ind(10, "parcial", 15.05) }))).toEqual({ value: 15.05, minimum: true });
  });
  it("não interpreta mínimo com capital incompleto", () => {
    expect(interestPerHundred(profile({ capitalTotal: ind(1000, "parcial"), percentualJuros: ind(10, "parcial", 15) }))).toBeNull();
  });
  it("não interpreta mínimo zero ou percentual indisponível", () => {
    expect(interestPerHundred(profile({ percentualJuros: ind(0, "parcial", 0) }))).toBeNull();
    expect(interestPerHundred(profile({ percentualJuros: ind(null, "indisponivel") }))).toBeNull();
  });
  it("mantém o percentual acumulado exato quando os valores do período são incompletos", () => {
    expect(interestPerHundred(profile({ capitalTotal: ind(null, "indisponivel"), jurosRecebidos: ind(0, "parcial"), percentualJuros: ind(20) }), true)).toEqual({ value: 20, minimum: false });
  });
  it("mantém o mínimo acumulado confiável sem usar capital ou limites monetários do período", () => {
    expect(interestPerHundred(profile({ capitalTotal: ind(0, "parcial"), jurosRecebidos: ind(null, "indisponivel"), percentualJuros: ind(10, "parcial", 15.05) }), true)).toEqual({ value: 15.05, minimum: true });
  });
  it("não usa valores inválidos nem um mínimo de indicador indisponível", () => {
    expect(interestPerHundred(profile({ percentualJuros: ind(NaN) }))).toBeNull();
    expect(interestPerHundred(profile({ percentualJuros: ind(null, "indisponivel", 20) }), true)).toBeNull();
  });
});