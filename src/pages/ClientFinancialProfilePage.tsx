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
import { fetchClientContractsProfile, filterContractsByPeriod } from "@/lib/client-contracts-profile";
import { Input } from "@/components/ui/input";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";

export default function ClientFinancialProfilePage() {
  const { clientId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const cycleId = params.get("ciclo");
  const periodMode = params.get("periodo") ?? "tudo";
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = iso(new Date());
  const de = params.get("de") ?? "", ate = params.get("ate") ?? "";
  const customInvalid = periodMode === "personalizado" && (!de || !ate || de > ate);
  const period = periodMode === "mes" ? { from: `${today.slice(0, 8)}01`, to: today }
    : periodMode === "personalizado" && !customInvalid ? { from: de, to: ate } : undefined;
  const periodKey = period ? `${period.from}_${period.to}` : "tudo";
  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("pt-BR");
  const periodLabel = period ? `${fmt(period.from)} a ${fmt(period.to)}` : undefined;
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(params); if (v === null) p.delete(k); else p.set(k, v); setParams(p, { replace: true }); };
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
    queryKey: ["client-financial-profile", clientId, scope, periodKey],
    placeholderData: (prev) => prev,
    enabled: valid && !!client.data && scopeReady && !customInvalid,
    queryFn: () => fetchClientFinancialProfile(clientId!, loanIds, period),
  });

  const payments = useQuery({
    queryKey: ["client-payment-profile", clientId, scope, periodKey],
    placeholderData: (prev) => prev,
    enabled: valid && !!client.data && scopeReady && !customInvalid,
    queryFn: () => fetchClientPaymentProfile(clientId!, loanIds, period),
  });

  const contracts = useQuery({
    queryKey: ["client-contracts-profile", clientId, scope],
    enabled: valid && !!client.data && scopeReady && !customInvalid,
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
            <Select value={cycle ? cycle.rootId : "all"} onValueChange={(v) => setParam("ciclo", v === "all" ? null : v)}>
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
            <Select value={periodMode} onValueChange={(v) => setParam("periodo", v === "tudo" ? null : v)}>
              <SelectTrigger aria-label="Período" className="h-9 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="tudo">Período: todo o histórico</SelectItem>
                <SelectItem value="mes">Este mês</SelectItem>
                <SelectItem value="personalizado">Período personalizado</SelectItem>
              </SelectContent>
            </Select>
            {periodMode === "personalizado" && (
              <div className="grid grid-cols-2 gap-2">
                <Input type="date" aria-label="Data inicial" className="h-9" value={de} max={ate || undefined} onChange={(e) => setParam("de", e.target.value || null)} />
                <Input type="date" aria-label="Data final" className="h-9" value={ate} min={de || undefined} onChange={(e) => setParam("ate", e.target.value || null)} />
              </div>
            )}
            {customInvalid && <p role="alert" className="text-[11px] text-amber-700">Informe uma data inicial e uma data final válidas (início até fim) para ver os resultados.</p>}
            {cycle && !!profile.data?.unlinkedPayments && <p data-testid="unlinked-note" className="text-[11px] text-muted-foreground">{profile.data.unlinkedPayments} pagamento(s) do cliente sem contrato vinculado ficaram fora deste ciclo.</p>}
          </div>
        )}
        {customInvalid ? null : <Tabs defaultValue="resumo">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="resumo">Resumo</TabsTrigger>
            <TabsTrigger value="pagamentos">Pagamentos</TabsTrigger>
            <TabsTrigger value="contratos">Contratos</TabsTrigger>
          </TabsList>
          <TabsContent value="resumo">
            <FinancialProfileView profile={profile.data} periodLabel={periodLabel} scopeLabel={cycle ? "ciclo" : "histórico"} />
          </TabsContent>
          <TabsContent value="pagamentos">
            {payments.isError ? (
              <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar os pagamentos. Tente novamente.</CardContent></Card>
            ) : !payments.data ? (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
            ) : (
              <>
                {periodLabel && <p className="mb-2 text-[11px] text-muted-foreground">Parcelas com vencimento de {periodLabel}, com a situação {period!.to < today ? `em ${fmt(period!.to)}` : "atual"}.</p>}
                <PaymentProfileView profile={payments.data} />
              </>
            )}
          </TabsContent>
          <TabsContent value="contratos">
            {contracts.isError ? (
              <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar os contratos. Tente novamente.</CardContent></Card>
            ) : !contracts.data ? (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
            ) : (
              <>
                {periodLabel && <p className="mb-2 text-[11px] text-muted-foreground">Operações realizadas de {periodLabel}; situação atual de cada contrato.</p>}
                <ContractsProfileView inPeriod={!!period} profile={period ? filterContractsByPeriod(contracts.data, period) : contracts.data} />
              </>
            )}
          </TabsContent>
        </Tabs>}
        </>
      )}
    </div>
  );
}
