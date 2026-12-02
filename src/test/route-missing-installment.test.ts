import { describe, expect, it } from "vitest";
import { installmentMissingAmount } from "@/pages/DailyCashPage";
import { formatCurrency } from "@/lib/loan-utils";

/**
 * O card da Rota do Dia mostra "Faltam R$ XX,XX para completar a parcela"
 * somente quando a parcela está parcialmente paga. O valor vem dos campos
 * numéricos da própria parcela (amount e paid_amount) e nunca passa do saldo
 * restante do empréstimo.
 */

const missing = (amount: unknown, paid_amount: unknown, loan_remaining_balance: unknown) =>
  installmentMissingAmount({ amount, paid_amount, loan_remaining_balance });

/** Intl pt-BR separa "R$" do número com espaço fino: normalizado para comparar. */
const plain = (value: string) => value.replace(/\u00a0/g, " ");

describe("linha 'Faltam R$ ... para completar a parcela' na Rota do Dia", () => {
  it("usa o valor restante da própria parcela quando ela está parcialmente paga", () => {
    expect(missing(110, 50, 390)).toBe(60);
    expect(missing(200, 40, 560)).toBe(160);
    expect(missing(130, 111, 669)).toBe(19);
  });

  it("preserva os centavos da parcela", () => {
    expect(missing(42.0625, 18.2525, 23.81)).toBe(23.81);
    expect(plain(formatCurrency(missing(42.0625, 18.2525, 23.81)))).toBe("R$ 23,81");
  });

  it("oculta a linha quando nada foi pago na parcela", () => {
    expect(missing(110, 0, 390)).toBe(0);
    expect(missing(110, null, 390)).toBe(0);
    expect(missing(110, undefined, 390)).toBe(0);
    expect(missing(110, "", 390)).toBe(0);
  });

  it("oculta a linha quando a parcela fica completa (pagamento ou estorno total)", () => {
    expect(missing(110, 110, 390)).toBe(0);
    expect(missing(110, 110.004, 390)).toBe(0);
    expect(missing(110, 150, 390)).toBe(0);
  });

  it("nunca mostra valor maior que o saldo restante do empréstimo", () => {
    expect(missing(200, 40, 100)).toBe(100);
    expect(missing(200, 40, 0.005)).toBe(0);
  });

  it("oculta a linha com dados inválidos em vez de inventar valor", () => {
    for (const amount of [null, undefined, "inválido", NaN, Infinity, -100]) {
      expect(missing(amount, 40, 390)).toBe(0);
    }
    for (const paid_amount of [null, undefined, "inválido", NaN, Infinity, -1]) {
      expect(missing(200, paid_amount, 390)).toBe(0);
    }
  });

  it("aceita os valores numéricos gravados como texto pelo banco", () => {
    expect(missing("110.00", "50.00", "390.00")).toBe(60);
    expect(plain(formatCurrency(missing("110.00", "50.00", "390.00")))).toBe("R$ 60,00");
  });
});

describe("precisão em centavos", () => {
  it("mostra R$ 0,01 restante em parcela de 100,00 com 99,99 pagos", () => {
    expect(missing(100, 99.99, 500)).toBe(0.01);
    expect(missing("100.00", "99.99", "500.00")).toBe(0.01);
  });
  it("estorno de pagamento parcial volta a ocultar ou recalcula a linha", () => {
    expect(missing(100, 40, 500)).toBe(60);
    expect(missing(100, 0, 500)).toBe(0);
  });
  it("limite pelo saldo também em centavos", () => {
    expect(missing(100, 50, 0.01)).toBe(0.01);
  });
});
