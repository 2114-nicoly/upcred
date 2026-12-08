import type { PaymentProfile } from "@/lib/client-payment-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Info } from "lucide-react";
import { behavioralPresentation } from "@/lib/profile-zero-presentation";

function InfoLabel({ label, explanation }: { label: string; explanation: string }) {
  return (
    <div className="flex min-w-0 items-start gap-1">
      <p className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{label}</p>
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="-mt-1 h-8 w-8 shrink-0 text-muted-foreground" aria-label={`Sobre ${label}`} title={`Sobre ${label}`}>
            <Info aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={16} className="max-w-[calc(100vw-2rem)] space-y-2 text-xs">
          <p className="font-semibold">{label}</p>
          <p>{explanation}</p>
          <p className="text-muted-foreground">Os avisos de histórico incompleto continuam valendo. Dados sem informação suficiente não são tratados como conclusivos.</p>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Stat({ label, value, testId, explanation, hint }: { label: string; value: string; testId: string; explanation: string; hint?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2.5">
      <InfoLabel label={label} explanation={explanation} />
      <p data-testid={testId} className="min-w-0 break-words text-right text-sm font-semibold tabular-nums">{value}</p>
      {hint && <p className="col-span-2 text-[11px] leading-snug text-muted-foreground">{hint}</p>}
    </div>
  );
}

const pct = (v: number) => `${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

export default function PaymentProfileView({ profile: p, periodLabel, historicalDate }: { profile: PaymentProfile; periodLabel?: string; historicalDate?: string }) {
  const behavior = behavioralPresentation(p);
  const conclusive = p.punctuality.status === "completo" && p.punctuality.value !== null;
  const punctText = behavior?.awaiting ? "Aguardando avaliação" : p.punctuality.status === "indisponivel" ? "Indisponível" : conclusive && p.punctuality.value !== null ? pct(p.punctuality.value) : "Pontualidade inconclusiva";
  const denom = behavior?.denominator ?? (p.paidOnTime + p.paidLate + p.overdueOpen.count);
  const middle = behavior ? p.partialPayments.value : p.paidLate;
  const last = behavior ? (p.behavioral?.missedAtDue ?? 0) : p.overdueOpen.count;
  const count = (n: number) => behavior?.unavailable ? "Indisponível" : `${n}${behavior && p.status === "parcial" ? "*" : ""}`;
  const w = (n: number) => (denom ? `${(n / denom) * 100}%` : "0%");
  return (
    <div className="space-y-3">
      <p data-testid="p-situation" className="text-[11px] leading-snug text-muted-foreground">
        {behavior ? "Pontualidade desde o início do acompanhamento; atrasos anteriores não penalizam. " : ""}
        {historicalDate ? `Situação no final do período selecionado, em ${historicalDate}.` : "Situação atual das parcelas."}
        {periodLabel ? ` Parcelas com vencimento de ${periodLabel}.` : " Considera parcelas com vencimento até hoje."}
      </p>
      <section className="space-y-2 border-b pb-3" aria-label="Pontualidade">
        <InfoLabel label="Pontualidade" explanation={behavior ? "Combina as parcelas já quitadas na implantação, presumidas pontuais, com os vencimentos avaliados depois. Hoje ainda está aberto. Pagamentos parciais e ausências não cumprem o prazo; recuperar depois não apaga o atraso. A presunção não atribui datas de pagamento e essa análise não altera parcelas nem saldos." : "Mostra a proporção de parcelas totalmente pagas no prazo entre as pagas no prazo, as totalmente pagas com atraso e as atrasadas ainda em aberto. Por exemplo: 8 no prazo entre 10 parcelas consideradas representam 80%. Um pagamento parcial não é uma parcela quitada. Parcelas pagas sem data confiável ficam fora dessa avaliação."} />
        <p data-testid="p-punct" className="break-words text-2xl font-semibold tabular-nums">{punctText}</p>
        {!!p.presumedInitialOnTime && <p className="text-[11px] leading-snug text-muted-foreground">{p.presumedInitialOnTime} parcela(s) já quitada(s) na implantação: pontualidade inicial presumida, sem atribuir datas de pagamento. Nos filtros, essa base pertence ao período da implantação.</p>}
        {!!p.unknownPaidDate && <p className="text-[11px] text-muted-foreground">{p.unknownPaidDate} {behavior ? "vencimento(s) sem provas suficientes ficaram fora." : "parcela(s) paga(s) sem data ficaram fora."}</p>}
        {denom === 0 ? (
          <p className="text-xs text-muted-foreground">Sem parcelas vencidas suficientes para avaliar.</p>
        ) : (
          <>
            <div className="flex h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Barra de pontualidade: ${p.paidOnTime} no prazo, ${middle} ${behavior ? "parciais no vencimento" : "quitadas com atraso"} e ${last} ${behavior ? "não cumpridas" : "atrasadas em aberto"}`}>
              <div className="bg-success" style={{ width: w(p.paidOnTime) }} />
              <div className="bg-warning" style={{ width: w(middle) }} />
              <div className="bg-destructive" style={{ width: w(last) }} />
            </div>
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <p className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full bg-success" />Quitadas no prazo <span className="ml-auto font-medium tabular-nums">{p.paidOnTime}</span></p>
              <p className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full bg-warning" />{behavior ? "Parciais no vencimento" : "Quitadas com atraso"} <span className="ml-auto font-medium tabular-nums">{middle}</span></p>
              <p className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full bg-destructive" />{behavior ? "Não cumpridas no vencimento" : "Atrasadas em aberto"} <span className="ml-auto font-medium tabular-nums">{last}</span></p>
            </div>
            {p.punctuality.status !== "completo" && <p className="text-[11px] text-muted-foreground">A barra mostra somente as parcelas que puderam ser classificadas; o histórico incompleto impede uma conclusão.</p>}
          </>
        )}
      </section>

      <Card>
        <CardContent className="p-3">
          <InfoLabel label="Parcelas em atraso" explanation={behavior ? "Vencimentos acompanhados após o marco que ainda não foram cumpridos. O faltante é da análise de pontualidade, não um saldo financeiro; a distribuição real das parcelas não muda. Pendências anteriores continuam no saldo devedor do Resumo, sem penalizar esta avaliação." : "Quantidade de parcelas que já passaram do vencimento e ainda não foram totalmente pagas, junto com a soma do que falta pagar nelas. Se uma parcela de R$ 100 recebeu R$ 40, entram apenas os R$ 60 restantes. Não inclui multas nem parcelas que ainda vão vencer. A situação segue a data indicada no topo desta aba."} />
          <p data-testid="p-open" className="mt-1 flex flex-wrap items-baseline justify-between gap-2 text-lg font-semibold tabular-nums">
            <span>{count(p.overdueOpen.count)}{!behavior?.unavailable && <span className="ml-1 text-xs font-normal text-muted-foreground">parcela(s)</span>}</span>
            <span>{behavior?.unavailable ? "—" : `${formatCurrency(p.overdueOpen.amount)}${behavior && p.status === "parcial" ? "*" : ""}`}</span>
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">{behavior ? "Faltante para cumprir os vencimentos acompanhados; não é saldo financeiro." : "Valor que ainda falta pagar nas parcelas atrasadas."}</p>
        </CardContent>
      </Card>

      <section aria-labelledby="payment-detail-heading">
        <h2 id="payment-detail-heading" className="text-sm font-semibold">Detalhamento dos pagamentos</h2>
        <div className="mt-1 divide-y">
          <Stat label={behavior ? "Parcelas consideradas" : historicalDate ? "Parcelas vencidas até essa data" : "Parcelas vencidas até hoje"} value={String(p.dueUntilToday)} testId="p-due" explanation={behavior ? "Inclui as parcelas inicialmente presumidas pontuais e os vencimentos acompanhados até a data de referência. A base presumida entra no período da implantação; avaliações posteriores respeitam os vencimentos selecionados. Pendências anteriores não são penalizações." : "Conta as parcelas regulares com vencimento até a data de referência, incluindo as que vencem nesse dia, já pagas ou não. Com período selecionado, considera os vencimentos dentro dele. Parcelas canceladas, substituídas por renovação ou renegociação e multas ficam fora. Parcelas sem situação histórica conhecida também ficam fora."} />
          <Stat label="Quitadas no prazo" value={count(p.paidOnTime)} testId="p-ontime" explanation={behavior ? "Soma as parcelas inicialmente presumidas pontuais e as integralmente cumpridas no prazo depois da implantação, sem duplicar parcelas nem inventar datas antigas." : "Parcelas totalmente pagas sem atraso, com data de pagamento confiável. Receber apenas parte do valor não quita a parcela. O calendário do contrato é respeitado."} />
          <Stat label={behavior ? "Atrasos recuperados" : "Quitadas com atraso"} value={count(p.paidLate)} testId="p-late" explanation="Parcelas totalmente pagas depois do prazo, com data confiável. Uma parcela atrasada que recebeu só parte do valor continua em aberto, não entra aqui. Nos contratos diários, domingos não contam como dias de atraso." />
          <Stat label="Atraso médio das quitadas" testId="p-avg" explanation="Média dos dias de atraso somente das parcelas totalmente pagas com atraso. Por exemplo: atrasos de 2 e 4 dias dão uma média de 3 dias. Não mede o atraso das parcelas ainda abertas. Nos contratos diários, domingos não contam. Sem datas suficientes, aparece indisponível ou parcial." value={p.avgLateDays.value === null ? "Indisponível" : `${p.avgLateDays.value.toLocaleString("pt-BR")} dia(s)${p.avgLateDays.status === "parcial" ? "*" : ""}`} />
          <Stat label={behavior ? "Parciais no vencimento" : "Pagamentos parciais registrados"} testId="p-partial" value={behavior ? count(p.partialPayments.value) : `${p.partialPayments.value}${p.partialPayments.status === "parcial" ? "*" : ""}`} explanation={behavior ? "Vencimentos que receberam apenas parte do valor até o prazo. Recuperar o faltante depois não apaga esse registro de atraso." : "Conta registros de pagamento em que algum valor foi aplicado sem quitar totalmente a parcela naquele momento. Não é uma contagem de parcelas quitadas nem de parcelas que continuam parciais hoje: uma mesma parcela pode receber vários pagamentos. Pagamentos antigos sem detalhe e registros estornados ficam fora."} hint={behavior ? "Conta vencimentos acompanhados, não registros de pagamento." : periodLabel ? "Contagem de registros disponíveis dos contratos selecionados, não apenas de pagamentos feitos no período. Uma parcela pode ter recebido vários pagamentos parciais." : "Um pagamento parcial não significa que a parcela foi totalmente quitada."} />
          {behavior && <>
            <Stat label="Antecipações" testId="p-advance" value={count(behavior.anticipated)} explanation="Vencimentos com valor antecipado comprovado. Depois de cumprir o dia, o excedente cobre pendências antigas antes de antecipar vencimentos futuros." />
            <Stat label="Faltante no vencimento" testId="p-missing-due" value={behavior.unavailable ? "Indisponível" : `${formatCurrency(behavior.missingAtDue)}${p.status === "parcial" ? "*" : ""}`} explanation="Valor que faltou nos prazos avaliados, mesmo quando recuperado depois. Não é saldo devedor nem movimentação de caixa." />
          </>}
        </div>
      </section>

      <div className="space-y-1">
        {!behavior && !!p.historicalUnknown && <p data-testid="p-hist-unknown" className="text-[11px] text-muted-foreground">Situação histórica indisponível: {p.historicalUnknown} parcela(s).</p>}
        {p.notes.map((n) => <p key={n} className="text-[11px] leading-snug text-muted-foreground">{n}</p>)}
        {p.status === "parcial" && <p className="text-[10px] text-muted-foreground">* Valor parcial: o histórico não tem todos os dados necessários.</p>}
      </div>
    </div>
  );
}
