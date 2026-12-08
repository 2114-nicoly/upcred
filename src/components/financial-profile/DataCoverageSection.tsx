import { ChevronDown, Info } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { DataCoverage } from "@/lib/client-data-coverage";
import type { ProfileTrackingDates } from "@/lib/profile-zero-presentation";

const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("pt-BR");

export default function DataCoverageSection({ coverage, scopeLabel, trackingDates }: { coverage: DataCoverage; scopeLabel: string; trackingDates?: ProfileTrackingDates }) {
  const c = coverage;
  const old: string[] = [];
  if (c.prepaidImportedLoans) old.push(`${c.prepaidImportedLoans} contrato(s) importado(s) já tinham valores pagos antes de entrar no sistema, sem divisão entre juros e capital.`);
  if (c.undetailedEvents) old.push(`${c.undetailedEvents} pagamento(s) registrado(s) sem detalhe por parcela.`);
  if (c.installmentOnlyLoans) old.push(`${c.installmentOnlyLoans} contrato(s) com pagamentos anotados só nas parcelas, sem registro no caixa.`);
  if (c.unlinkedPayments) old.push(`${c.unlinkedPayments} pagamento(s) sem contrato vinculado.`);
  return (
    <Collapsible className="rounded-md border bg-muted/30 text-xs">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2 text-left text-muted-foreground">
        <Info className="h-3.5 w-3.5" />
        <span className="flex-1 font-medium">Sobre os dados deste cliente</span>
        <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-1.5 px-3 pb-3 text-muted-foreground">
        <p className="text-[11px]">Informações deste {scopeLabel}, calculadas a partir dos registros do próprio cliente.</p>
        {trackingDates ? <>
          {([
            ["Cadastro do cliente", trackingDates.registered],
            ["Primeiro empréstimo registrado", trackingDates.firstRegisteredLoan],
            ["Início do acompanhamento", trackingDates.trackingStart],
            ["Primeiro contrato acompanhado", trackingDates.firstTrackedLoan],
          ] as const).map(([label, value]) => <p key={label}>{label}: <b className="text-foreground">{value ? fmt(value) : "não identificado"}</b></p>)}
          <p className="text-[11px]">Os valores acumulados incluem a condição financeira inicial. A pontualidade começa no acompanhamento, sem penalizar atrasos anteriores.</p>
        </> : <p>Primeiro empréstimo: <b className="text-foreground">{c.firstLoanDate ? fmt(c.firstLoanDate) : "não identificado"}</b></p>}
        <p>Importação: <b className="text-foreground">{c.importDate ? `${fmt(c.importDate)}${c.importedLoans > 1 ? ` (${c.importedLoans} contratos importados)` : ""}` : "nenhum contrato importado"}</b></p>
        <p>Pagamentos detalhados desde: <b className="text-foreground">{c.detailedSince ? fmt(c.detailedSince) : "não foi possível identificar uma data confiável"}</b></p>
        {old.length ? (
          <div>
            <p>Pagamentos antigos sem divisão entre juros e capital: <b className="text-foreground">sim</b></p>
            <ul className="ml-4 list-disc">{old.map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
        ) : <p>Pagamentos antigos sem divisão entre juros e capital: <b className="text-foreground">nenhum encontrado</b></p>}
        <p className="text-[11px]">Mesmo após essas datas, podem existir registros que não foram feitos no sistema.</p>
      </CollapsibleContent>
    </Collapsible>
  );
}
