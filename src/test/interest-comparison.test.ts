import { describe, expect, it } from "vitest";
import { resolveInterestComparison } from "@/components/financial-profile/interest-comparison";
import type { ClientFinancialProfile, Indicator } from "@/lib/client-financial-profile";

const ind = (value: number | null, status: Indicator["status"] = "completo", min?: number): Indicator => ({ value, status, min, notes: [] });
const profile = (capital: Indicator, interest: Indicator) => ({ capitalTotal: capital, jurosRecebidos: interest }) as ClientFinancialProfile;

describe("comparação dos valores acumulados já calculados", () => {
  it("mantém proporção quando juros ultrapassam 100% e destaca o excesso em reais", () => {
    const result = resolveInterestComparison(profile(ind(1000), ind(1500)));
    expect(result?.capitalWidth).toBeCloseTo(100 / 1.5);
    expect(result?.interestWidth).toBe(100);
    expect(result?.excess).toBe(500);
    expect(result?.minimum).toBe(false);
  });
  it("identifica mínimo e só confirma excesso que o próprio mínimo comprova", () => {
    const result = resolveInterestComparison(profile(ind(1000), ind(1800, "parcial", 1200)));
    expect(result?.interest).toBe(1200);
    expect(result?.excess).toBe(200);
    expect(result?.minimum).toBe(true);
  });
  it("não confirma excesso por valor parcial nem limite máximo", () => {
    const result = resolveInterestComparison(profile(ind(1000), { ...ind(1800, "parcial", 800), max: 2000 }));
    expect(result?.excess).toBe(0);
    expect(result?.interestWidth).toBe(80);
  });
  it("não compara sem capital completo ou juros confiáveis", () => {
    expect(resolveInterestComparison(profile(ind(1000, "parcial"), ind(1500)))).toBeNull();
    expect(resolveInterestComparison(profile(ind(1000), ind(1500, "parcial")))).toBeNull();
    expect(resolveInterestComparison(profile(ind(0), ind(1500)))).toBeNull();
    expect(resolveInterestComparison(profile(ind(1000), ind(NaN)))).toBeNull();
  });
  it("preserva um mínimo zero sem afirmar ausência de juros", () => {
    expect(resolveInterestComparison(profile(ind(1000), ind(100, "parcial", 0)))?.interest).toBe(0);
    expect(resolveInterestComparison(profile(ind(1000), ind(100, "parcial", 0)))?.minimum).toBe(true);
  });
});