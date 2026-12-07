import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BarChart3 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fetchClientFinancialProfile } from "@/lib/client-financial-profile";
import FinancialProfileView from "@/components/financial-profile/FinancialProfileView";

export default function ClientFinancialProfilePage() {
  const { clientId } = useParams();
  const navigate = useNavigate();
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
  const profile = useQuery({
    queryKey: ["client-financial-profile", clientId],
    enabled: valid && !!client.data,
    queryFn: () => fetchClientFinancialProfile(clientId!),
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
        <FinancialProfileView profile={profile.data} />
      )}
    </div>
  );
}
