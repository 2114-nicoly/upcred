import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fetchClientFinancialProfile } from "@/lib/client-financial-profile";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fetchClientPaymentProfile } from "@/lib/client-payment-profile";
import PaymentProfileView from "@/components/financial-profile/PaymentProfileView";
import ContractsProfileView from "@/components/financial-profile/ContractsProfileView";
import { fetchClientContractsProfile } from "@/lib/client-contracts-profile";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";

export default function ClientFinancialProfilePage() {
  const { clientId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const cycleId = params.get("ciclo");
  const valid = !!clientId && /^[0-9a-f-]{36}$/i.test(clientId);

  const client = useQuery({
    queryKey: ["client-name", clientId],
    enabled: valid,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id,name").eq("id", clientId!).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const allContracts = useQuery({
    queryKey: ["client-contracts-profile", clientId, "all"],
    enabled: valid && !!client.data,
    queryFn: () => fetchClientContractsProfile(clientId!),
  });
  const cycle = cycleId ? allContracts.data?.cycles.find((c) => c.rootId === cycleId) : undefined;
  const loanIds = cycle?.loanIds;
  const scopeReady = !cycleId || !!cycle || allContracts.isSuccess || allContracts.isError;
  const scope = loanIds ? cycle!.rootId : "all";

  const profile = useQuery({
    queryKey: ["client-financial-profile", clientId, scope],
    enabled: valid && !!client.data && scopeReady,
    queryFn: () => fetchClientFinancialProfile(clientId!, loanIds),
  });

  const payments = useQuery({
    queryKey: ["client-payment-profile", clientId, scope],
    enabled: valid && !!client.data && scopeReady,
    queryFn: () => fetchClientPaymentProfile(clientId!, loanIds),
  });

  const contracts = useQuery({
    queryKey: ["client-contracts-profile", clientId, scope],
    enabled: valid && !!client.data && scopeReady,
    queryFn: () => fetchClientContractsProfile(clientId!, loanIds),
  });

  const back = () => (window.history.length > 1 ? navigate(-1) : navigate(`/clients/${clientId}`));

  return (
    <div className="mx-auto max-w-3xl space-y-3 p-3 pb-24">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="ghost" onClick={back} aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0">
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <BarChart3 className="h-3 w-3" /> Perfil financeiro · todo o histórico
          </p>
          <h1 className="truncate text-xl font-bold">{client.data?.name ?? (client.isLoading ? "Carregando…" : "Cliente")}</h1>
        </div>
      </div>

      {!valid || (client.isSuccess && !client.data) ? (
        <Card><CardContent className="p-4 text-sm text-muted-foreground">Cliente não encontrado ou sem permissão de acesso.</CardContent></Card>
      ) : client.isError || profile.isError ? (
        <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar o perfil financeiro. Tente novamente.</CardContent></Card>
      ) : !profile.data ? (
        <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
      ) : (
        <>
        {allContracts.data && allContracts.data.cycles.length > 0 && (
          <div className="space-y-1">
            <Select value={cycle ? cycle.rootId : "all"} onValueChange={(v) => { const p = new URLSearchParams(params); if (v === "all") p.delete("ciclo"); else p.set("ciclo", v); setParams(p, { replace: true }); }}>
              <SelectTrigger aria-label="Ciclo de empréstimo" className="h-9 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todo o histórico</SelectItem>
                {allContracts.data.cycles.map((c, i) => (
                  <SelectItem key={c.rootId} value={c.rootId}>
                    Ciclo {allContracts.data.cycles.length - i} · início {new Date(`${c.startDate}T12:00:00`).toLocaleDateString("pt-BR")} · {c.situation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {cycle && <p className="text-[11px] text-muted-foreground">Pagamentos sem contrato vinculado não entram em nenhum ciclo.</p>}
          </div>
        )}
        <Tabs defaultValue="resumo">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="resumo">Resumo</TabsTrigger>
            <TabsTrigger value="pagamentos">Pagamentos</TabsTrigger>
            <TabsTrigger value="contratos">Contratos</TabsTrigger>
          </TabsList>
          <TabsContent value="resumo">
            <FinancialProfileView profile={profile.data} />
          </TabsContent>
          <TabsContent value="pagamentos">
            {payments.isError ? (
              <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar os pagamentos. Tente novamente.</CardContent></Card>
            ) : !payments.data ? (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
            ) : (
              <PaymentProfileView profile={payments.data} />
            )}
          </TabsContent>
          <TabsContent value="contratos">
            {contracts.isError ? (
              <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar os contratos. Tente novamente.</CardContent></Card>
            ) : !contracts.data ? (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
            ) : (
              <ContractsProfileView profile={contracts.data} />
            )}
          </TabsContent>
        </Tabs>
        </>
      )}
    </div>
  );
}
