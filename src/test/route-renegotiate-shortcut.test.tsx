import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  assertOpen: vi.fn(), readOnly: false, status: "open", mutations: vi.fn(),
}));
vi.mock("@/hooks/useConfirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/hooks/useEffectiveScope", () => ({ useEffectiveScope: () => ({ readOnly: mocks.readOnly }) }));
vi.mock("@/hooks/useScopedActiveCash", () => ({
  useScopedActiveCash: () => ({ cashDate: "2026-12-02", ready: true }),
}));
vi.mock("@/lib/loan-cash", () => ({ assertScopedCashOpen: mocks.assertOpen }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const result = { data: table === "loans" ? {
        id: "loan-1", amount: 1000, total_amount: 1200, remaining_balance: 1200,
        interest_type: "percentage", interest_value: 20, installment_count: 4,
        payment_type: "daily", loan_date: "2026-12-01", status: mocks.status,
        client_id: "client-1", worker_id: "worker-1", admin_id: "admin-1",
        clients: { name: "Ana", full_name: "Ana", phone: null },
      } : [], error: null };
      const query: any = { then: (resolve: any) => Promise.resolve(result).then(resolve) };
      for (const method of ["select", "eq", "is", "order", "limit"]) query[method] = () => query;
      query.single = query.maybeSingle = () => Promise.resolve(result);
      query.insert = query.update = query.delete = mocks.mutations;
      return query;
    },
  },
}));
import LoanDetailPage from "@/pages/LoanDetailPage";

let currentUrl = "";
function Probe() {
  const location = useLocation();
  currentUrl = location.pathname + location.search;
  return null;
}
function openShortcut() {
  const params = new URLSearchParams({ action: "renegotiate", date: "2026-12-01",
    returnTo: "/?date=2026-12-01&routeFilter=overdue&routeSearch=Ana" });
  render(<MemoryRouter initialEntries={[`/loans/loan-1?${params}`]}>
    <Probe /><Routes>
      <Route path="/loans/:loanId" element={<LoanDetailPage />} />
      <Route path="/" element={<div />} />
    </Routes>
  </MemoryRouter>);
}
beforeEach(() => {
  mocks.assertOpen.mockReset().mockResolvedValue({ cashDate: "2026-12-01" });
  mocks.mutations.mockReset(); mocks.status = "open"; mocks.readOnly = false;
});
afterEach(cleanup);

describe("atalho de renegociação da Rota", () => {
  it("valida a data selecionada e o escopo do empréstimo, sem registrar ao abrir", async () => {
    openShortcut();
    await screen.findByRole("dialog");
    expect(mocks.assertOpen).toHaveBeenCalledExactlyOnceWith("2026-12-01", { workerId: "worker-1", adminId: "admin-1" });
    expect(new URLSearchParams(currentUrl.split("?")[1]).has("action")).toBe(false);
    expect(mocks.mutations).not.toHaveBeenCalled();
  });
  it("cancelar retorna com a mesma data, pesquisa e filtro", async () => {
    openShortcut();
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape", code: "Escape", keyCode: 27 });
    await waitFor(() => expect(currentUrl).toBe("/?date=2026-12-01&routeFilter=overdue&routeSearch=Ana"));
    expect(mocks.assertOpen).toHaveBeenCalledTimes(1);
    expect(mocks.mutations).not.toHaveBeenCalled();
  });
  it("caixa fechado bloqueia o atalho sem registrar nada", async () => {
    mocks.assertOpen.mockRejectedValue(new Error("Caixa fechado"));
    openShortcut();
    await waitFor(() => expect(mocks.assertOpen).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(new URLSearchParams(currentUrl.split("?")[1]).has("action")).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.mutations).not.toHaveBeenCalled();
  });
  it.each(["paid", "renegotiated"])("empréstimo %s não abre a renegociação", async (status) => {
    mocks.status = status; openShortcut();
    await waitFor(() => expect(new URLSearchParams(currentUrl.split("?")[1]).has("action")).toBe(false));
    expect(mocks.assertOpen).not.toHaveBeenCalled();
    expect(mocks.mutations).not.toHaveBeenCalled();
  });
  it("modo somente visualização não permite usar o atalho", async () => {
    mocks.readOnly = true; openShortcut();
    await waitFor(() => expect(new URLSearchParams(currentUrl.split("?")[1]).has("action")).toBe(false));
    expect(mocks.assertOpen).not.toHaveBeenCalled();
    expect(mocks.mutations).not.toHaveBeenCalled();
  });
});