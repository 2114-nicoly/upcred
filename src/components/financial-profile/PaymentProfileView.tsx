import type { PaymentProfile } from "@/lib/client-payment-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";

function Stat({ label, value, testId, hint }: { label: string; value: string; testId: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-3">
        <p className="text-[11px] leading-tight text-muted-foreground">{label}</p>
        <p data-testid={testId} className="mt-1 text-base font-semibold tabular-nums">{value}</p>
        {hint && <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

const pct = (v: number) => `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

export default function PaymentProfileView({ profile: p }: { profile: PaymentProfile }) {
  const conclusive = p.punctuality.status === "completo" && p.punctuality.value !== null;
  const punctText = p.punctuality.status === "indisponivel" ? "Indisponível" : conclusive ? pct(p.punctuality.value!) : "Pontualidade inconclusiva";
  const denom = p.paidOnTime + p.paidLate + p.overdueOpen.count;
  const w = (n: number) => (denom ? `${(n / denom) * 100}%` : "0%");
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Parcelas vencidas até hoje" value={String(p.dueUntilToday)} testId="p-due" />
        <Stat label="Pagas integralmente no prazo" value={String(p.paidOnTime)} testId="p-ontime" />
        <Stat label="Pagas integralmente com atraso" value={String(p.paidLate)} testId="p-late" />
        <Stat label="Pontualidade" value={punctText} testId="p-punct"
          hint={p.unknownPaidDate ? `${p.unknownPaidDate} parcela(s) paga(s) sem data ficaram fora.` : undefined} />
        <Stat label="Média de atraso (quitadas com atraso)" testId="p-avg"
          value={p.avgLateDays.value === null ? "Indisponível" : `${p.avgLateDays.value.toLocaleString("pt-BR")} dia(s)${p.avgLateDays.status === "parcial" ? "*" : ""}`} />
        <Stat label="Pagamentos parciais" testId="p-partial" value={`${p.partialPayments.value}${p.partialPayments.status === "parcial" ? "*" : ""}`} />
        <Stat label="Vencidas em aberto" testId="p-open" value={`${p.overdueOpen.count} · ${formatCurrency(p.overdueOpen.amount)}`} />
      </div>
      <Card>
        <CardContent className="space-y-2 p-3">
          <p className="text-sm font-semibold">Pontualidade</p>
          {denom === 0 ? (
            <p className="text-xs text-muted-foreground">Sem parcelas vencidas suficientes para avaliar.</p>
          ) : (
            <>
              <div className="flex h-3 overflow-hidden rounded-full bg-muted" aria-label="Barra de pontualidade">
                <div className="bg-emerald-500" style={{ width: w(p.paidOnTime) }} />
                <div className="bg-amber-400" style={{ width: w(p.paidLate) }} />
                <div className="bg-red-400" style={{ width: w(p.overdueOpen.count) }} />
              </div>
              <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500" />No prazo {p.paidOnTime}</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />Com atraso {p.paidLate}</span>
                <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-400" />Em aberto {p.overdueOpen.count}</span>
              </div>
            </>
          )}
          {!!p.historicalUnknown && (
            <p data-testid="p-hist-unknown" className="text-[11px] text-muted-foreground">Situação histórica indisponível: {p.historicalUnknown} parcela(s).</p>
          )}
          {p.notes.map((n) => <p key={n} className="text-[11px] text-amber-700">{n}</p>)}
        </CardContent>
      </Card>
      {p.notes.length > 0 && <p className="text-[10px] text-muted-foreground">* Valor parcial: o histórico não tem todos os dados necessários.</p>}
    </div>
  );
}
