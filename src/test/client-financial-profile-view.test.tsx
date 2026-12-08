import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";
import { computeClientFinancialProfile } from "@/lib/client-financial-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { resolveInterestComparison } from "@/components/financial-profile/interest-comparison";

const base = { client_id: "c", created_at: "2026-01-01", status: "paid", remaining_balance: 0 };
const pay = (id: string, v: number, extra: any = {}) => ({ id, event_type: "pagamento", origin: "rota", client_id: "c", loan_id: "L1", amount_in: v, ...extra });
const norm = (s: string | null) => (s ?? "").replace(/\u00a0/g, " ");

describe("Página Perfil Financeiro", () => {
  it("exibe exatamente os valores da função e destaca juros acima do capital", () => {
    const p = computeClientFinancialProfile({ clientId: "c", renegotiations: [],
      loans: [{ ...base, id: "L1", amount: 100, total_amount: 250.55 }], events: [pay("a", 250.55)] });
    render(<FinancialProfileView profile={p} />);
    for (const k of ["capitalOriginal", "capitalTotal", "capitalRecuperado", "jurosRecebidos", "saldoDevedor"] as const)
      expect(norm(screen.getByTestId(`m-${k}`).textContent)).toBe(norm(formatCurrency((p[k] as any).value)));
    expect(screen.getByTestId("m-percentualJuros").textContent).toBe("150,55%");
    expect(norm(screen.getByTestId("exceed").textContent)).toContain(norm(formatCurrency(50.55)));
  });

  it("parcial não é conclusivo e indisponível não vira zero", () => {
    const p = computeClientFinancialProfile({ clientId: "c", renegotiations: [], events: [pay("a", 300)],
      loans: [{ ...base, id: "L1", amount: 100, total_amount: 400, is_imported_ongoing: true, amount_already_paid: 50 }] });
    render(<FinancialProfileView profile={p} />);
    expect(screen.getByTestId("m-percentualJuros").textContent).toBe("No mínimo 225,00%"); // 225 dos 300 normais; os 50 prévios continuam sem divisão exata.
    expect(p.jurosRecebidos.status).toBe("parcial");
    expect(screen.getByTestId("m-totalRecebido").textContent).toContain("*");
    expect(resolveInterestComparison(p)?.excess).toBe(125);
    expect(resolveInterestComparison(p)?.minimum).toBe(true);
    const empty = computeClientFinancialProfile({ clientId: "c", loans: [], events: [], renegotiations: [] });
    render(<FinancialProfileView profile={empty} />);
    expect(screen.getAllByTestId("m-percentualJuros")[1].textContent).toBe("Percentual inconclusivo");
  });
});
