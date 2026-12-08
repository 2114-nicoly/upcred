/**
 * Carregamento único (somente leitura) dos dados do Perfil Financeiro.
 * Uma busca paginada por tabela alimenta Resumo, Pagamentos e Contratos;
 * as permissões continuam sendo as do usuário (RLS).
 */
import { supabase } from "@/integrations/supabase/client";
import type { ProfileZeroContext } from "./client-profile-zero";

export interface ClientProfileData {
  clientId: string;
  loans: any[];
  events: any[];
  renegotiations: any[];
  installments: any[];
  /** Present only after an authorized read of an existing permanent activation. */
  profileZero?: ProfileZeroContext;
}

async function fetchAll<T>(build: (a: number, b: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let a = 0; ; a += 1000) {
    const { data, error } = await build(a, a + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function fetchClientProfileData(clientId: string, zeroScope?: { adminId: string }): Promise<ClientProfileData> {
  const loans = await fetchAll<any>((a, b) => supabase.from("loans")
    .select("id,client_id,admin_id,worker_id,amount,total_amount,remaining_balance,status,payment_type,loan_date,created_at,renewed_from_loan_id,is_imported_ongoing,amount_already_paid")
    .eq("client_id", clientId).order("created_at").order("id").range(a, b));
  const ids = loans.map((l) => l.id);
  const [events, renegotiations, installments] = await Promise.all([
    fetchAll<any>((a, b) => supabase.from("daily_events")
      .select("id,event_type,origin,admin_id,worker_id,client_id,loan_id,amount_in,amount_out,reversed_at,metadata,created_at,cash_date")
      .eq("client_id", clientId)
      .in("event_type", ["pagamento", "recebimento_multa", "renovacao", "emprestimo_novo"])
      .order("created_at").order("id").range(a, b)),
    ids.length ? fetchAll<any>((a, b) => supabase.from("loan_renegotiations")
      .select("id,original_loan_id,new_loan_id,released_to_client,client_paid_amount,created_at")
      .in("original_loan_id", ids).order("created_at").order("id").range(a, b)) : Promise.resolve([]),
    (async () => {
      const out: any[] = [];
      for (let k = 0; k < ids.length; k += 100) {
        const chunk = ids.slice(k, k + 100);
        out.push(...await fetchAll<any>((a, b) => supabase.from("installments")
          .select("id,loan_id,amount,paid_amount,due_date,status,is_penalty,paid_at")
          .in("loan_id", chunk).order("id").range(a, b)));
      }
      return out;
    })(),
  ]);
  const result: ClientProfileData = { clientId, loans, events, renegotiations, installments };
  // Explicit profile-only opt-in; RLS remains authoritative. Never call activation.
  if (zeroScope) {
    const { data: activation, error } = await supabase.from("client_profile_zero_activations")
      .select("id,admin_id,activated_at,financial_date,source_frontier")
      .eq("admin_id", zeroScope.adminId).maybeSingle();
    if (error) throw error;
    if (activation) {
      const snapshots = await fetchAll<any>((a, b) => supabase.from("client_profile_zero_contracts")
        .select("activation_id,admin_id,worker_id,client_id,loan_id,initial_condition,evidence_notes")
        .eq("activation_id", activation.id).eq("admin_id", zeroScope.adminId).eq("client_id", clientId)
        .order("loan_id").range(a, b));
      result.profileZero = { activation: activation as unknown as ProfileZeroContext["activation"], snapshots };
    }
  }
  return result;
}
