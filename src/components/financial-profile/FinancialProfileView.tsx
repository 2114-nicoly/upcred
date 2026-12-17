import type { ClientFinancialProfile, Indicator } from "@/lib/client-financial-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Info } from "lucide-react";
import { resolveInterestComparison } from "./interest-comparison";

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

/** Uses the already-computed percentage; period amounts are not its accumulated basis. */
export function interestPerHundred(p: ClientFinancialProfile, inPeriod = false): { value: number; minimum: boolean } | null {
  const percent = p.percentualJuros;
  const capRef = p.capitalReferencia ?? p.capitalTotal;
  const complete = percent.status === "completo" && percent.value !== null && Number.isFinite(percent.value)
    && (inPeriod || [capRef, p.jurosRecebidos].every((i) => i.status === "completo" && i.value !== null));
  if (complete && percent.value !== null) return { value: percent.value, minimum: false };
  const capitalComplete = inPeriod || (capRef.status === "completo" && capRef.value !== null);
  if (capitalComplete && percent.status === "parcial" && percent.min != null && Number.isFinite(percent.min) && percent.min > 0) {
    return { value: percent.min, minimum: true };
  }
  return null;
}

export function displayPercent(p: ClientFinancialProfile, inPeriod = false): string {
  const result = interestPerHundred(p, inPeriod);
  return result ? `${result.minimum ? "No mínimo " : ""}${pctText(result.value)}` : "Percentual inconclusivo";
}

function Metric({ label, explanation, context, interpretation, ind, kind = "money", testId, text, layout = "card" }: { label: string; explanation: string; context: string; interpretation?: string; ind: Indicator; kind?: "money" | "percent"; testId: string; text?: string; layout?: "card" | "row" | "plain" }) {
  const s = STATUS[ind.status];
  const content = (
      <div className={layout === "row" ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2.5" : "min-w-0"}>
        <div className="min-w-0">
          <div className="flex min-w-0 items-start gap-1">
            <p className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{label}</p>
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="-mt-1 h-8 w-8 shrink-0 text-muted-foreground" aria-label={`Sobre ${label}`} title={`Sobre ${label}`}>
                  <Info aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="max-w-[calc(100vw-2rem)] space-y-2 text-xs" align="start" collisionPadding={16}>
                <p className="font-semibold">{label}</p>
                <p>{explanation}</p>
                <p className="text-muted-foreground">{context}</p>
                <p className="text-muted-foreground">Se houver dados incompletos, o aviso do indicador explica a limitação. “No mínimo” é só o valor comprovado: o valor real pode ser maior.</p>
              </PopoverContent>
            </Popover>
          </div>
          {ind.status !== "completo" && <Badge variant="outline" className={`px-1.5 py-0 text-[10px] ${s.cls}`}>{s.label}</Badge>}
        </div>
        <p data-testid={testId} className={layout === "row" ? "min-w-0 break-words text-right text-sm font-semibold tabular-nums" : "mt-1 break-words text-lg font-semibold tabular-nums"}>{text ?? displayBound(ind, kind) ?? displayIndicator(ind, kind)}</p>
        {interpretation && <p className="mt-1 text-xs leading-snug text-muted-foreground">{interpretation}</p>}
        {ind.status !== "completo" && ind.notes.length > 0 && (
          <p className="col-span-2 mt-0.5 text-[11px] leading-snug text-muted-foreground">{ind.notes[0]}</p>
        )}
        {(kind === "money" || text === undefined || /No mínimo/.test(text)) && <div className="col-span-2"><Explain ind={ind} kind={kind} /></div>}
      </div>
  );
  return layout === "card" ? <Card><CardContent className="p-3">{content}</CardContent></Card> : content;
}

export default function FinancialProfileView({ profile: p, accumulatedProfile, periodLabel, historicalDate, scopeLabel = "histórico" }: { profile: ClientFinancialProfile; accumulatedProfile?: ClientFinancialProfile; periodLabel?: string; historicalDate?: string; scopeLabel?: string }) {
  const sfx = periodLabel ? " (no período)" : "";
  const comparison = accumulatedProfile ? resolveInterestComparison(accumulatedProfile) : periodLabel ? null : resolveInterestComparison(p);
  const scope = scopeLabel === "ciclo" ? "do ciclo selecionado" : "de todo o histórico deste cliente";
  const zero = !!p.zeroBaseline;
  const moneyContext = zero ? (periodLabel ? `Somente movimentações posteriores de ${periodLabel}; a base inicial fica separada, sem datas fictícias.` : "Inclui os valores consolidados dos ativos no início do acompanhamento e as operações posteriores, sem contar dívida transferida como dinheiro novo.") : periodLabel ? `Considera somente os valores de ${periodLabel}, dentro ${scope}, usando também os registros anteriores para identificar cada valor.` : `Considera os registros ${scope}.`;
  const accumulatedContext = `É acumulado ${scope}, mesmo quando você escolhe um período. Não é calculado apenas com os valores do período.`;
  const perHundred = interestPerHundred(p, !!periodLabel);
  const interpretation = perHundred
    ? `A cada R$ 100 de capital de referência, você recebeu ${perHundred.minimum ? "no mínimo " : ""}${formatCurrency(perHundred.value)} em juros.${periodLabel || scopeLabel === "ciclo" ? ` Esse valor considera o acumulado ${scope}.` : ""}`
    : undefined;

  return (
    <div className="space-y-3">
      {zero && <p className="text-[11px] text-muted-foreground">{periodLabel ? "Movimentações posteriores no período; a base inicial não representa entrada ou saída nessa data." : "Valores financeiros acumulados: condição inicial dos contratos acompanhados mais operações posteriores. A pontualidade considera apenas o acompanhamento."}</p>}
      {periodLabel && (
        <p data-testid="period-note" className="text-[11px] text-muted-foreground">
          {historicalDate && <>Visão histórica: pagamentos válidos até {historicalDate}. Estornos posteriores não alteram os valores daquela data. </>}
          Valores de {periodLabel}, {zero ? "sem atribuir os valores iniciais ao período." : "considerando também os registros anteriores."} “Quanto ainda deve” mostra a dívida atual; o percentual de juros considera o acumulado {scope}.
          {historicalDate && <> O percentual e a comparação acumulados mostram os recebimentos válidos atualmente, fora da visão histórica.</>}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label={"Capital de referência" + sfx} explanation="Maior valor de dinheiro seu que esteve efetivamente com o cliente em cada ciclo, somando os ciclos independentes. Capital devolvido e emprestado de novo numa renovação não conta outra vez; só um aumento real acima da referência anterior entra. Juros, multas e dívidas incorporadas não aumentam a referência. Exemplo: R$ 1.000 renovados várias vezes continuam R$ 1.000; se o capital subir de fato para R$ 1.200, a referência passa a R$ 1.200." context={moneyContext} ind={p.capitalReferencia ?? p.capitalTotal} testId="m-capitalReferencia" />
        <Metric label={"Total pago pelo cliente" + sfx} explanation="Soma dos pagamentos recebidos, incluindo devolução do dinheiro emprestado, juros e multas. Descontos e dívidas transferidas para outro contrato não são pagamentos. Na visão histórica, só estornos feitos até a data final invalidam o pagamento; na visão atual, pagamentos estornados ficam fora." context={moneyContext} ind={p.totalRecebido} testId="m-totalRecebido" />
        <Metric label={"Juros já recebidos" + sfx} explanation="Parte dos pagamentos identificada como juros que você já recebeu. Juros apenas previstos no contrato não entram aqui. Não é lucro líquido: despesas não foram descontadas." context={moneyContext} ind={p.jurosRecebidos} testId="m-jurosRecebidos" />
        <Metric label={periodLabel ? "Quanto ainda deve (hoje, fora do período)" : "Quanto ainda deve"} explanation="Saldo que ainda falta pagar nos contratos ativos, conforme o saldo atual registrado. Não é apenas o dinheiro originalmente emprestado: pode incluir juros ainda devidos no contrato." context={`Mostra a dívida atual ${scope}, não a dívida em uma data passada. Multas pendentes são tratadas separadamente.`} ind={p.saldoDevedor} testId="m-saldoDevedor" />
      </div>

      <section className="space-y-3 border-y py-3" aria-label="Juros e comparação">
        <Metric layout="plain" label={`Juros recebidos sobre o capital de referência (acumulado do ${scopeLabel})`} explanation="Compara os juros já recebidos com o capital de referência. Por exemplo: R$ 500 de juros recebidos sobre R$ 1.000 de capital de referência são 50%, ou R$ 50 de juros a cada R$ 100. Pode passar de 100%. Não representa lucro líquido, pois não desconta despesas." context={accumulatedContext} interpretation={interpretation} ind={p.percentualJuros} kind="percent" testId="m-percentualJuros" text={displayPercent(p, !!periodLabel)} />

        <div className="space-y-2">
          <p className="text-xs font-semibold">Capital de referência × juros já recebidos (acumulado)</p>
          <p className="text-[11px] text-muted-foreground">Considera o acumulado {scope}, não apenas o período selecionado.</p>
          {!comparison ? (
            <p className="text-xs text-muted-foreground">Comparação indisponível: faltam dados no histórico.</p>
          ) : (
            <>
              {[{ l: "Capital de referência", v: comparison.capital, width: comparison.capitalWidth, c: "bg-primary", minimum: false }, { l: "Juros já recebidos", v: comparison.interest, width: comparison.interestWidth, c: "bg-success", minimum: comparison.minimum }].map((r) => (
                <div key={r.l}>
                  <div className="flex flex-wrap justify-between gap-x-2 text-[11px]"><span>{r.l}</span><span className="tabular-nums">{r.minimum ? "No mínimo " : ""}{formatCurrency(r.v)}</span></div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <div className={`h-full rounded-full ${r.c}`} style={{ width: `${r.width}%` }} />
                  </div>
                </div>
              ))}
              {comparison.excess > 0 && (
                <p data-testid="exceed" className="border-l-2 border-success pl-2 text-xs font-medium text-foreground">
                  Os juros já recebidos superaram o capital de referência em {comparison.minimum ? "no mínimo " : ""}{formatCurrency(comparison.excess)}.
                </p>
              )}
              {comparison.minimum && (
                <p className="text-[11px] text-muted-foreground">A barra de juros mostra somente o mínimo comprovado; o valor real pode ser maior.{comparison.excess === 0 ? " Esse mínimo não comprova que os juros superaram o capital de referência." : ""}</p>
              )}
            </>
          )}
          <p className="text-[11px] leading-snug text-muted-foreground">Juros recebidos não significam lucro líquido: despesas não foram descontadas. Também não significam que o dinheiro emprestado foi recuperado ou que a dívida está quitada.</p>
        </div>
      </section>

      <section aria-labelledby="financial-detail-heading">
        <h2 id="financial-detail-heading" className="text-sm font-semibold">Detalhamento financeiro</h2>
        <div className="mt-1 divide-y">
        <Metric layout="row" label={"Total dos empréstimos iniciais" + sfx} explanation="Soma do dinheiro emprestado no início de cada ciclo, sem os juros contratados. Por exemplo: dois empréstimos iniciais de R$ 500 somam R$ 1.000." context={moneyContext} ind={p.capitalOriginal} testId="m-capitalOriginal" />
        <Metric layout="row" label={"Dinheiro extra liberado nas renovações" + sfx} explanation="Dinheiro novo que o cliente recebeu ao renovar ou renegociar. Se uma dívida de R$ 600 passou para um novo contrato e o cliente recebeu mais R$ 200, só os R$ 200 entram aqui. A dívida transferida não é dinheiro novo." context={moneyContext} ind={p.capitalAdicional} testId="m-capitalAdicional" />
        <Metric layout="row" label={"Total efetivamente liberado" + sfx} explanation="Soma dos empréstimos iniciais com o dinheiro extra liberado depois, contando cada liberação. Difere do capital de referência porque o capital devolvido e emprestado de novo aparece aqui outra vez. Não inclui juros contratados nem dívida transferida para outro contrato." context={moneyContext} ind={p.capitalTotal} testId="m-capitalTotal" />
        <Metric layout="row" label={"Dinheiro emprestado já recuperado" + sfx} explanation="Parte do que o cliente pagou que devolve o dinheiro emprestado. Não inclui juros nem multas. Uma dívida transferida para outro contrato não é dinheiro recuperado." context={moneyContext} ind={p.capitalRecuperado} testId="m-capitalRecuperado" />
        <Metric layout="row" label={"Multas já recebidas" + sfx} explanation="Soma das multas que o cliente pagou e que estão registradas no histórico. Multas apenas cobradas, mas ainda não pagas, não entram aqui." context={moneyContext} ind={p.multasRecebidas} testId="m-multasRecebidas" />
        </div>
      </section>
      {periodLabel && p.zeroBaseline && <details className="border-t pt-3 text-xs">
        <summary className="cursor-pointer font-semibold">Base financeira inicial (fora do período)</summary>
        <p className="mt-2 text-[11px] text-muted-foreground">Fotografia no início do acompanhamento; valores antigos sem data de recebimento atribuída.</p>
        <div className="mt-1 divide-y">{([
          ["Valor emprestado inicial", "contractual_principal"],
          ["Juros contratados iniciais", "contracted_interest"],
          ["Pagamentos comprovados iniciais", "regular_cash_received"],
          ["Juros recebidos iniciais", "interest_received"],
          ["Capital recuperado inicial", "capital_recovered"],
          ["Saldo restante inicial", "remaining_balance"],
        ] as const).map(([label, key]) => p.zeroBaseline?.[key] ? <Metric key={key} layout="row" label={label} explanation="Condição consolidada na fotografia inicial, não uma movimentação do período. Valores sem prova permanecem desconhecidos." context="Não soma novamente aos valores do período." ind={p.zeroBaseline[key]} testId={`baseline-${key}`} /> : null)}</div>
      </details>}
      <p className="text-[10px] text-muted-foreground">* Valor parcial: o histórico não tem todos os dados necessários; o valor real pode ser maior.</p>
    </div>
  );
}
