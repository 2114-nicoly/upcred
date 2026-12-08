import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";

const ind = (value: number | null, status: any, o: any = {}) => ({ value, status, notes: status === "completo" ? [] : ["nota"], ...o });
const base = (o: any = {}) => ({
  clientId: "c", capitalOriginal: ind(1000, "completo"), capitalAdicional: ind(0, "completo"), capitalTotal: ind(1000, "completo"),
  capitalRecuperado: ind(500, "completo"), jurosRecebidos: ind(1200, "completo"), multasRecebidas: ind(0, "parcial"),
  totalRecebido: ind(1700, "completo"), saldoDevedor: ind(0, "completo"), percentualJuros: ind(120, "completo"), ...o,
});
const txt = (id: string) => screen.getByTestId(id).textContent!.replace(/\u00a0/g, " ");

describe("limites na interface", () => {
  it("exato aparece normal, inclusive acima de 100%", () => {
    render(<FinancialProfileView profile={base() as any} />);
    expect(txt("m-jurosRecebidos")).toBe("R$ 1.200,00");
    expect(txt("m-percentualJuros")).toBe("120,00%");
    expect(screen.queryByText("Entenda o cálculo")).toBeNull();
  });
  it("parcial com mínimo mostra 'No mínimo' e a faixa", () => {
    render(<FinancialProfileView profile={base({ jurosRecebidos: ind(100, "parcial", { min: 150.5, max: 300 }), percentualJuros: ind(10, "parcial", { min: 15.05 }) }) as any} />);
    expect(txt("m-jurosRecebidos")).toBe("No mínimo R$ 150,50");
    expect(txt("m-percentualJuros")).toBe("No mínimo 15,05%");
    expect(screen.getAllByTestId("bound-range")[0].textContent!.replace(/\u00a0/g, " ")).toBe("Entre R$ 150,50 e R$ 300,00.");
  });
  it("mínimo zero não sugere que não houve juros", () => {
    render(<FinancialProfileView profile={base({ jurosRecebidos: ind(0, "parcial", { min: 0, max: 200 }), percentualJuros: ind(0, "parcial", { min: 0 }) }) as any} />);
    expect(txt("m-jurosRecebidos")).toBe("Ainda não identificável");
    expect(txt("m-percentualJuros")).toBe("Percentual inconclusivo");
    expect(screen.getByText(/não significa que o cliente não pagou juros/)).toBeTruthy();
  });
  it("percentual mínimo só com capital total completo", () => {
    render(<FinancialProfileView profile={base({ capitalTotal: ind(1000, "parcial"), percentualJuros: ind(10, "parcial", { min: 15 }) }) as any} />);
    expect(txt("m-percentualJuros")).toBe("Percentual inconclusivo");
  });
  it("indisponível e parcial sem limite continuam como antes", () => {
    render(<FinancialProfileView profile={base({ jurosRecebidos: ind(null, "indisponivel"), capitalRecuperado: ind(80, "parcial") }) as any} />);
    expect(txt("m-jurosRecebidos")).toBe("Indisponível");
    expect(txt("m-capitalRecuperado")).toBe("R$ 80,00*");
  });
});
