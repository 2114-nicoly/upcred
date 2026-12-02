import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PaymentAmountSelector from "@/components/PaymentAmountSelector";
import {
  PaymentAmountState,
  createPaymentAmountState,
  parseAmountInput,
} from "@/lib/payment-amount";

afterEach(cleanup);

function Harness({ emptyManualField }: { emptyManualField?: boolean }) {
  const [state, setState] = useState<PaymentAmountState>(
    createPaymentAmountState(),
  );
  return (
    <PaymentAmountSelector
      installmentAmount={100}
      remainingBalance={5000}
      state={state}
      onChange={setState}
      emptyManualField={emptyManualField}
    />
  );
}

const openManual = () =>
  fireEvent.click(screen.getByRole("button", { name: "Digitar valor" }));

describe("campo manual da renovação", () => {
  it("abre vazio com 0,00 apenas como placeholder e sem aviso de valor vazio", () => {
    render(<Harness emptyManualField />);
    openManual();
    const input = screen.getByPlaceholderText("0,00") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("placeholder", "0,00");
    expect(screen.queryByText("Informe um valor válido")).toBeNull();
  });

  it("digita desde o primeiro caractere sem perder o campo nem o foco", () => {
    render(<Harness emptyManualField />);
    openManual();
    const input = screen.getByPlaceholderText("0,00") as HTMLInputElement;
    input.focus();
    for (const value of ["2", "20", "20,", "20,5", "20,50", "1.250,75"]) {
      fireEvent.change(input, { target: { value } });
      expect(screen.getByPlaceholderText("0,00")).toBe(input);
      expect(input).toHaveFocus();
      expect(input.value).toBe(value);
    }
    expect(parseAmountInput(input.value)).toBe(1250.75);
    fireEvent.blur(input);
    expect(input.value).toBe("1.250,75");
  });

  it("cola um valor e mantém o texto digitado até sair do campo", () => {
    render(<Harness emptyManualField />);
    openManual();
    const input = screen.getByPlaceholderText("0,00") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "R$ 1.250,75" } });
    expect(input.value).toBe("R$ 1.250,75");
    expect(parseAmountInput(input.value)).toBe(1250.75);
    fireEvent.blur(input);
    expect(input.value).toBe("1.250,75");
  });

  it("seleciona o conteúdo já preenchido ao tocar no campo", async () => {
    render(<Harness emptyManualField />);
    openManual();
    const input = screen.getByPlaceholderText("0,00") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "20,50" } });
    fireEvent.blur(input);
    fireEvent.focus(input);
    await waitFor(() => {
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe("20,50".length);
    });
  });

  it("mantém o aviso de valor vazio nas demais telas", () => {
    render(<Harness />);
    openManual();
    const input = screen.getByPlaceholderText("Ex.: 125,50") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(screen.getByText("Informe um valor válido")).toBeTruthy();
  });
});
