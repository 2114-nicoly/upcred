import type { ClientFinancialProfile, Indicator } from "@/lib/client-financial-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const STATUS: Record<Indicator["status"], { label: string; cls: string }> = {
  completo: { label: "Completo", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  parcial: { label: "Parcial", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  indisponivel: { label: "Indisponível", cls: "bg-muted text-muted-foreground" },
};

/** Valor exibido sem transformar desconhecido em zero. */
export function displayIndicator(ind: Indicator, kind: "money" | "percent" = "money"): string {
  if (ind.value === null || ind.status === "indisponivel") return "Indisponível";
  const txt = kind === "percent"
    ? `${ind.value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    : formatCurrency(ind.value);
  return ind.status === "parcial" ? `${txt}*` : txt;
}

const pctText = (v: number) => `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

/** Texto de um indicador parcial com limite mínimo comprovado (ou null se não houver limite). */
export function displayBound(ind: Indicator, kind: "money" | "percent" = "money"): string | null {
  if (ind.status !== "parcial" || ind.min === undefined || ind.min === null) return null;
  if (ind.min <= 0) return "Ainda não identificável";
  return `No mínimo ${kind === "percent" ? pctText(ind.min) : formatCurrency(ind.min)}`;
}

function Explain({ ind, kind }: { ind: Indicator; kind: "money" | "percent" }) {
  if (ind.status !== "parcial" || ind.min === undefined || ind.min === null) return null;
  const f = (v: number) => (kind === "percent" ? pctText(v) : formatCurrency(v));
  return (
    <details className="mt-1 text-[10px] leading-tight text-muted-foreground">
      <summary className="cursor-pointer select-none text-primary">Entenda o cálculo</summary>
      <p className="mt-1" data-testid="bound-range">
        {ind.max !== undefined && ind.max !== null ? `Entre ${f(ind.min)} e ${f(ind.max)}.` : `A partir de ${f(ind.min)}; o máximo não pode ser comprovado.`}
      </p>
      <p className="mt-0.5">
        {ind.min <= 0
          ? "O histórico ainda não permite identificar quanto foi juros. Isso não significa que o cliente não pagou juros."
          : "Parte dos pagamentos não mostra a divisão entre juros e capital (por exemplo, valores pagos antes da importação). Mostramos só o que pode ser comprovado."}
      </p>
    </details>
  );
}

/** Percentual só é conclusivo quando capital, juros e o próprio percentual estão completos. */
export function displayPercent(p: ClientFinancialProfile): string {
  const ok = [p.capitalTotal, p.jurosRecebidos, p.percentualJuros].every((i) => i.status === "completo" && i.value !== null);
  if (ok) return displayIndicator(p.percentualJuros, "percent");
  const capOk = p.capitalTotal.status === "completo" && p.capitalTotal.value !== null;
  const b = capOk && p.percentualJuros.min && p.percentualJuros.min > 0 ? displayBound(p.percentualJuros, "percent") : null;
  return b ?? "Percentual inconclusivo";
}

function Metric({ label, ind, kind = "money", testId, text }: { label: string; ind: Indicator; kind?: "money" | "percent"; testId: string; text?: string }) {
  const s = STATUS[ind.status];
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-start justify-between gap-1">
          <p className="text-[11px] leading-tight text-muted-foreground">{label}</p>
          <Badge variant="outline" className={`px-1.5 py-0 text-[10px] ${s.cls}`}>{s.label}</Badge>
        </div>
        <p data-testid={testId} className="mt-1 text-base font-semibold tabular-nums">{text ?? displayBound(ind, kind) ?? displayIndicator(ind, kind)}</p>
        {ind.status !== "completo" && ind.notes.length > 0 && (
          <p className="mt-0.5 text-[10px] leading-tight text-muted-foreground">{ind.notes[0]}</p>
        )}
        {(kind === "money" || text === undefined || /No mínimo/.test(text)) && <Explain ind={ind} kind={kind} />}
      </CardContent>
    </Card>
  );
}

export default function FinancialProfileView({ profile: p, periodLabel, scopeLabel = "histórico" }: { profile: ClientFinancialProfile; periodLabel?: string; scopeLabel?: string }) {
  const sfx = periodLabel ? " (no período)" : "";
  const cap = p.capitalTotal, jur = p.jurosRecebidos;
  const known = cap.value !== null && jur.value !== null;
  const bothComplete = known && cap.status === "completo" && jur.status === "completo";
  const max = known ? Math.max(cap.value!, jur.value!, 0.01) : 1;
  const exceed = bothComplete && jur.value! > cap.value! ? Math.round((jur.value! - cap.value!) * 100) / 100 : 0;

  return (
    <div className="space-y-3">
      {periodLabel && (
        <p data-testid="period-note" className="text-[11px] text-muted-foreground">
          Movimentações de {periodLabel}, calculadas sobre todo o histórico anterior. Saldo devedor é o atual; o percentual é acumulado.
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Metric label={"Capital original emprestado" + sfx} ind={p.capitalOriginal} testId="m-capitalOriginal" />
        <Metric label={"Capital adicional liberado" + sfx} ind={p.capitalAdicional} testId="m-capitalAdicional" />
        <Metric label={"Capital total emprestado" + sfx} ind={p.capitalTotal} testId="m-capitalTotal" />
        <Metric label={"Capital recuperado" + sfx} ind={p.capitalRecuperado} testId="m-capitalRecuperado" />
        <Metric label={"Juros efetivamente recebidos" + sfx} ind={p.jurosRecebidos} testId="m-jurosRecebidos" />
        <Metric label={"Multas recebidas" + sfx} ind={p.multasRecebidas} testId="m-multasRecebidas" />
        <Metric label={"Total recebido" + sfx} ind={p.totalRecebido} testId="m-totalRecebido" />
        <Metric label={periodLabel ? "Saldo devedor atual (hoje, fora do período)" : "Saldo devedor atual"} ind={p.saldoDevedor} testId="m-saldoDevedor" />
        <Metric label={`Juros sobre o capital (acumulado do ${scopeLabel})`} ind={p.percentualJuros} kind="percent" testId="m-percentualJuros" text={displayPercent(p)} />
      </div>

      <Card>
        <CardContent className="space-y-2 p-3">
          <p className="text-sm font-semibold">Capital emprestado × juros recebidos{sfx}</p>
          {!known ? (
            <p className="text-xs text-muted-foreground">Comparação indisponível: faltam dados no histórico.</p>
          ) : (
            <>
              {[{ l: "Capital emprestado", v: cap.value!, c: "bg-primary" }, { l: "Juros recebidos", v: jur.value!, c: "bg-emerald-500" }].map((r) => (
                <div key={r.l}>
                  <div className="flex justify-between text-[11px]"><span>{r.l}</span><span className="tabular-nums">{formatCurrency(r.v)}</span></div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <div className={`h-full rounded-full ${r.c}`} style={{ width: `${Math.min(100, (r.v / max) * 100)}%` }} />
                  </div>
                </div>
              ))}
              {exceed > 0 && !periodLabel && (
                <p data-testid="exceed" className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700">
                  Os juros recebidos superaram o capital emprestado em {formatCurrency(exceed)}.
                </p>
              )}
              {!bothComplete && (
                <p className="text-[11px] text-amber-700">Dados parciais: a comparação não é conclusiva.</p>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <p className="text-[10px] text-muted-foreground">* Valor parcial: o histórico não tem todos os dados necessários; o valor real pode ser maior.</p>
    </div>
  );
}
