import { beforeEach, describe, expect, it, vi } from "vitest";
import { zeroUiFixture, adminId, clientId } from "./fixtures/profile-zero-ui";

const mock = vi.hoisted(() => ({ rows: {} as Record<string, any>, errors: {} as Record<string, any>, calls: [] as any[] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: async (name: string, args: any) => {
  mock.calls.push({ table: name, args });
  return { data: mock.rows[name] ?? null, error: mock.errors[name] };
}, from(table: string) {
  const call = { table, filters: [] as any[] }; mock.calls.push(call);
  const q = {
    select: () => q, order: () => q, in: () => q,
    eq: (column: string, value: string) => { call.filters.push([column, value]); return q; },
    range: async () => ({ data: mock.rows[table] ?? [], error: mock.errors[table] }),
    maybeSingle: async () => ({ data: mock.rows[table]?.[0] ?? null, error: mock.errors[table] }),
  }; return q;
} } }));
import { fetchClientProfileData } from "@/lib/client-profile-data";

beforeEach(() => {
  const d = zeroUiFixture();
  mock.rows = { loans: d.loans, daily_events: d.events, get_client_profile_zero: d.profileZero };
  mock.errors = {}; mock.calls = [];
});
describe("leitura explícita do contexto de acompanhamento", () => {
  it("outros consumidores permanecem sem consulta à ativação", async () => {
    expect((await fetchClientProfileData(clientId)).profileZero).toBeUndefined();
    expect(mock.calls.some(c => c.table.includes("profile_zero"))).toBe(false);
  });
  it("ativação ausente preserva dados antigos e não busca fotografias", async () => {
    mock.rows.get_client_profile_zero = null;
    const d = await fetchClientProfileData(clientId, { adminId });
    expect(d.profileZero).toBeUndefined(); expect(d.loans).toHaveLength(2);
    expect(mock.calls.some(c => c.table === "client_profile_zero_contracts")).toBe(false);
  });
  it("ativação autorizada usa empresa e fotografias somente do cliente", async () => {
    const d = await fetchClientProfileData(clientId, { adminId });
    expect(d.profileZero?.snapshots).toHaveLength(1);
    expect(mock.calls.find(c => c.table === "get_client_profile_zero")?.args).toEqual({ p_client_id: clientId });
    expect(mock.calls.some(c => c.table === "client_profile_zero_activations")).toBe(false);
  });
  it("erro de acesso não vira contexto parcial ou ativação ausente", async () => {
    mock.errors.get_client_profile_zero = new Error("Leitura recusada");
    await expect(fetchClientProfileData(clientId, { adminId })).rejects.toThrow("Leitura recusada");
  });
  it("erro de fotografia interrompe a leitura completa", async () => {
    mock.errors.get_client_profile_zero = new Error("Fotografia indisponível");
    await expect(fetchClientProfileData(clientId, { adminId })).rejects.toThrow("Fotografia indisponível");
  });
  it("projeta centavos do calendário congelado, nunca os valores correntes", async () => {
    mock.rows.get_client_profile_zero.schedules = { newer: { complete: true, installments: [
      { id: "a", amount: 33.333333, analytical_money: { amount: 33.33 } },
      { id: "b", amount: 33.333333, analytical_money: { amount: 33.34 } },
    ] } };
    const d = await fetchClientProfileData(clientId, { adminId });
    expect(d.profileZero?.schedules?.newer.installments.map(i => i.amount)).toEqual([33.33, 33.34]);
  });
  it("não aceita contexto de outra empresa", async () => {
    await expect(fetchClientProfileData(clientId, { adminId: "outra" })).rejects.toThrow("fora da empresa");
  });
});