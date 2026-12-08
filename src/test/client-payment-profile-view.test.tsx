import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import PaymentProfileView from "@/components/financial-profile/PaymentProfileView";
import { computePaymentProfile } from "@/lib/client-payment-profile";

const loan = { id: "L1", client_id: "c", status: "open", payment_type: "monthly", created_at: "2026-01-01" };
const inst = (id: string, due: string, status: string, p: any = {}) => ({ id, loan_id: "L1", amount: 100, paid_amount: 100, due_date: due, status, is_penalty: false, ...p });
const ev = (inst: string, d: string) => ({ id: inst, event_type: "pagamento", loan_id: "L1", cash_date: d, metadata: { affected_installments: [{ installment_id: inst, amount_applied: 100, status_after: "paid" }] } });

it("exibe os valores da função; parcial fica inconclusivo", () => {
  const p = computePaymentProfile({ clientId: "c", today: "2026-03-10", loans: [loan],
    installments: [inst("a", "2026-01-10", "paid"), inst("b", "2026-02-10", "paid")], events: [ev("a", "2026-01-10"), ev("b", "2026-02-12")] });
  render(<PaymentProfileView profile={p} />);
  expect(screen.getByTestId("p-ontime").textContent).toBe("1");
  expect(screen.getByTestId("p-late").textContent).toBe("1");
  expect(screen.getByTestId("p-punct").textContent).toBe("50,00%");
  expect(screen.getByTestId("p-avg").textContent).toBe("2 dia(s)");
  const q = computePaymentProfile({ clientId: "c", today: "2026-03-10", loans: [{ ...loan, is_imported_ongoing: true }],
    installments: [inst("a", "2026-01-10", "paid"), inst("b", "2026-02-10", "paid")], events: [ev("b", "2026-02-10")] });
  render(<PaymentProfileView profile={q} />);
  expect(screen.getAllByTestId("p-punct")[1].textContent).toBe("Pontualidade inconclusiva");
});
