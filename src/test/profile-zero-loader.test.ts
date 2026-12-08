import { beforeEach, describe, expect, it, vi } from "vitest";
import { zeroUiFixture, adminId, clientId } from "./fixtures/profile-zero-ui";

const mock = vi.hoisted(() => ({ rows: {} as Record<string, any>, errors: {} as Record<string, any>, calls: [] as any[] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from(table: string) {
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
  mock.rows = { loans: d.loans, daily_events: d.events, client_profile_zero_activations: [d.profileZero?.activation], client_profile_zero_contracts: d.profileZero?.snapshots };
  mock.errors = {}; mock.calls = [];
});
describe("leitura explícita do contexto de acompanhamento", () => {
  it("outros consumidores permanecem sem consulta à ativação", async () => {
    expect((await fetchClientProfileData(clientId)).profileZero).toBeUndefined();
    expect(mock.calls.some(c => c.table.includes("profile_zero"))).toBe(false);
  });
  it("ativação ausente preserva dados antigos e não busca fotografias", async () => {
    mock.rows.client_profile_zero_activations = [];
    const d = await fetchClientProfileData(clientId, { adminId });
    expect(d.profileZero).toBeUndefined(); expect(d.loans).toHaveLength(2);
    expect(mock.calls.some(c => c.table === "client_profile_zero_contracts")).toBe(false);
  });
  it("ativação autorizada usa empresa e fotografias somente do cliente", async () => {
    const d = await fetchClientProfileData(clientId, { adminId });
    expect(d.profileZero?.snapshots).toHaveLength(1);
    expect(mock.calls.find(c => c.table === "client_profile_zero_activations")?.filters).toEqual([["admin_id", adminId]]);
    expect(mock.calls.find(c => c.table === "client_profile_zero_contracts")?.filters).toEqual([["activation_id", "zero"], ["admin_id", adminId], ["client_id", clientId]]);
  });
  it("erro de acesso não vira contexto parcial ou ativação ausente", async () => {
    mock.errors.client_profile_zero_activations = new Error("Leitura recusada");
    await expect(fetchClientProfileData(clientId, { adminId })).rejects.toThrow("Leitura recusada");
  });
  it("erro de fotografia interrompe a leitura completa", async () => {
    mock.errors.client_profile_zero_contracts = new Error("Fotografia indisponível");
    await expect(fetchClientProfileData(clientId, { adminId })).rejects.toThrow("Fotografia indisponível");
  });
});