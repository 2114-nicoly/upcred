import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { buildClientFinancialProfile } from "@/lib/client-financial-profile";
import { fetchClientProfileData, type ClientProfileData } from "@/lib/client-profile-data";
import { useMemo } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { buildClientPaymentProfile } from "@/lib/client-payment-profile";
import PaymentProfileView from "@/components/financial-profile/PaymentProfileView";
import ContractsProfileView from "@/components/financial-profile/ContractsProfileView";
import { buildClientContractsProfile, filterContractsByPeriod } from "@/lib/client-contracts-profile";
import { Input } from "@/components/ui/input";
import DataCoverageSection from "@/components/financial-profile/DataCoverageSection";
import { computeDataCoverage } from "@/lib/client-data-coverage";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";
import { profileTrackingDates } from "@/lib/profile-zero-presentation";
import { validZeroDay } from "@/lib/client-profile-zero";

export default function ClientFinancialProfilePage() {
  const { clientId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const cycleId = params.get("ciclo");
  const periodMode = params.get("periodo") ?? "tudo";
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = iso(new Date());
  const de = params.get("de") ?? "", ate = params.get("ate") ?? "";
  const customInvalid = periodMode === "personalizado" && (!validZeroDay(de) || !validZeroDay(ate) || de > ate);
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
      if (!clientId) throw new Error("Cliente não informado.");
      const { data, error } = await supabase.from("clients").select("id,name,created_at,admin_id").eq("id", clientId).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  // Uma única busca alimenta as três abas; ciclos e períodos só recalculam em memória.
  // gcTime 0: ao reabrir o perfil os dados são sempre buscados de novo.
  const data = useQuery({
    queryKey: ["client-profile-data", clientId],
    enabled: valid && !!client.data,
    gcTime: 0,
    refetchOnMount: "always",
    queryFn: () => {
      if (!clientId || !client.data?.admin_id) throw new Error("Cliente não informado.");
      return fetchClientProfileData(clientId, { adminId: client.data.admin_id });
    },
  });
  const derived = <T,>(fn: (d: ClientProfileData) => T) => ({ isError: data.isError, data: data.data ? fn(data.data) : undefined });
  const allContracts = useMemo(() => derived((d) => {
    const p = buildClientContractsProfile(d);
    return { ...p, cycles: p.cycles.map((c, i) => ({ ...c, stableNumber: c.stableNumber ?? p.cycles.length - i })) };
  }), [data.data, data.isError]);
  const cycle = cycleId ? allContracts.data?.cycles.find((c) => c.rootId === cycleId) : undefined;
  const loanIds = cycle?.loanIds;
  const blocked = customInvalid;
  const profile = useMemo(() => (blocked ? { isError: false, data: undefined } : derived((d) => buildClientFinancialProfile(d, loanIds, period))),
    [data.data, data.isError, cycle?.rootId, periodKey, blocked]);
  const accumulatedProfile = useMemo(() => period && !blocked && data.data ? buildClientFinancialProfile(data.data, loanIds) : undefined,
    [data.data, cycle?.rootId, !!period, blocked]);
  const payments = useMemo(() => (blocked ? { isError: false, data: undefined } : derived((d) => buildClientPaymentProfile(d, loanIds, period))),
    [data.data, data.isError, cycle?.rootId, periodKey, blocked]);
  const coverage = useMemo(() => (data.data ? computeDataCoverage(data.data, loanIds) : undefined), [data.data, cycle?.rootId]);
  const trackingDates = useMemo(() => data.data ? profileTrackingDates(data.data, client.data?.created_at) : undefined, [data.data, client.data?.created_at]);
  const zero = data.data?.profileZero;
  const initialDates = useMemo(() => Object.fromEntries((zero?.snapshots ?? []).map(s => [s.loan_id, s.initial_condition.loan.loan_date])), [zero]);
  const requestedTab = params.get("aba");
  const selectedTab = requestedTab && ["resumo", "pagamentos", "contratos"].includes(requestedTab) ? requestedTab : "resumo";
  const contracts = useMemo(() => (blocked ? { isError: false, data: undefined } : derived((d) => {
    const p = buildClientContractsProfile(d, loanIds);
    return { ...p, cycles: p.cycles.map(c => ({ ...c, stableNumber: allContracts.data?.cycles.find(a => a.rootId === c.rootId)?.stableNumber ?? c.stableNumber })) };
  })), [data.data, data.isError, cycle?.rootId, blocked, allContracts.data]);

  const back = () => (window.history.length > 1 ? navigate(-1) : navigate(`/clients/${clientId}`));

  return (
    <div className="mx-auto max-w-3xl space-y-3 p-3 pb-24">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="ghost" onClick={back} aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0">
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <BarChart3 className="h-3 w-3" /> Perfil financeiro · {zero ? "acompanhamento" : "todo o histórico"}
          </p>
          <h1 className="truncate text-xl font-bold">{client.data?.name ?? (client.isLoading ? "Carregando…" : "Cliente")}</h1>
        </div>
      </div>

      {!valid || (client.isSuccess && !client.data) ? (
        <Card><CardContent className="p-4 text-sm text-muted-foreground">Cliente não encontrado ou sem permissão de acesso.</CardContent></Card>
      ) : client.isError || profile.isError ? (
        <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar o perfil financeiro. Tente novamente.</CardContent></Card>
      ) : !profile.data && !customInvalid ? (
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
                    Ciclo {c.stableNumber ?? allContracts.data.cycles.length - i} · início {new Date(`${c.startDate}T12:00:00`).toLocaleDateString("pt-BR")} · {c.situation}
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
        {coverage && <DataCoverageSection coverage={coverage} trackingDates={zero ? trackingDates : undefined} scopeLabel={cycle ? "ciclo" : "histórico"} />}
        {customInvalid ? null : <Tabs value={selectedTab} onValueChange={v => setParam("aba", v === "resumo" ? null : v)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="resumo">Resumo</TabsTrigger>
            <TabsTrigger value="pagamentos">Pagamentos</TabsTrigger>
            <TabsTrigger value="contratos">Contratos</TabsTrigger>
          </TabsList>
          <TabsContent value="resumo">
            <FinancialProfileView profile={profile.data} accumulatedProfile={accumulatedProfile} periodLabel={periodLabel} historicalDate={period && period.to < today ? fmt(period.to) : undefined} scopeLabel={cycle ? "ciclo" : "histórico"} />
          </TabsContent>
          <TabsContent value="pagamentos">
            {payments.isError ? (
              <Card><CardContent className="p-4 text-sm text-destructive">Não foi possível carregar os pagamentos. Tente novamente.</CardContent></Card>
            ) : !payments.data ? (
              <Card><CardContent className="p-4 text-sm text-muted-foreground">Calculando…</CardContent></Card>
            ) : (
              <>
                <PaymentProfileView profile={payments.data} periodLabel={periodLabel} historicalDate={period && period.to < today ? fmt(period.to) : undefined} />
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
                <ContractsProfileView initialDates={initialDates} inPeriod={!!period} profile={period ? filterContractsByPeriod(contracts.data, period) : contracts.data} />
              </>
            )}
          </TabsContent>
        </Tabs>}
        </>
      )}
    </div>
  );
}
