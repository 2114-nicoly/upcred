import { useState } from "react";
import { ChevronDown, AlertTriangle, Info } from "lucide-react";
import type { ContractsProfile, ContractOp, ContractCycle } from "@/lib/client-contracts-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const KIND = { original: "Empréstimo inicial", renovacao: "Renovação", renegociacao: "Renegociação" } as const;
const STATUS: Record<string, string> = { open: "Ativo", overdue: "Atrasado", paid: "Quitado", cancelled: "Cancelado", renegotiated: "Renegociado", renewed: "Renovado" };
const fmtDate = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR") : "Indisponível");
const situ = (op: ContractOp) => op.closedBy === "renovacao" ? "Encerrado por renovação" : op.closedBy === "renegociacao" ? "Encerrado por renegociação" : STATUS[op.status] ?? op.status;
const money = (v: number | null) => (v === null ? "Não registrado" : formatCurrency(v));

function Label({ label, explanation }: { label: string; explanation: string }) {
  return <div className="flex min-w-0 items-start gap-1">
    <span className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">{label}</span>
    <Popover><PopoverTrigger asChild>
      <Button type="button" variant="ghost" size="icon" className="-mt-1 h-8 w-8 shrink-0 text-muted-foreground" aria-label={`Sobre ${label}`} title={`Sobre ${label}`}><Info aria-hidden="true" /></Button>
    </PopoverTrigger><PopoverContent align="start" collisionPadding={16} className="max-w-[calc(100vw-2rem)] space-y-2 text-xs">
      <p className="font-semibold">{label}</p><p>{explanation}</p><p className="text-muted-foreground">Valores não registrados não são tratados como zero. Os avisos de dados incompletos continuam valendo.</p>
    </PopoverContent></Popover>
  </div>;
}

function Stat({ label, value, testId, explanation }: { label: string; value: string; testId: string; explanation: string }) {
  return <Card><CardContent className="p-3"><Label label={label} explanation={explanation} /><p data-testid={testId} className="mt-1 text-lg font-semibold tabular-nums">{value}</p></CardContent></Card>;
}

function OpRow({ op, initialDate }: { op: ContractOp; initialDate?: string }) {
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [[op.initial ? "Data original registrada" : "Data", fmtDate(op.initial ? initialDate ?? null : op.date)], ["Valor contratado (sem juros)", money(op.contracted)], ["Juros previstos no contrato", money(op.interest)], ["Situação", situ(op)]];
  const amounts = [
    { label: op.initial ? "Pagamentos acumulados comprovados" : "Dinheiro pago nesta operação", value: op.initial ? money(op.paid) : op.kind === "original" ? "—" : money(op.paid), explanation: op.initial ? "Base inicial comprovada mais os recebimentos posteriores. Não é dinheiro recebido na data de implantação." : "Dinheiro que o cliente pagou ao renovar ou renegociar, quando registrado. Não é o total de pagamentos do contrato. No empréstimo inicial, este campo não se aplica." },
    { label: "Saldo transferido do contrato anterior", value: money(op.absorbed), explanation: "Dívida do contrato anterior que passou para este contrato. Não é dinheiro pago pelo cliente nem dinheiro novo emprestado." },
    { label: op.kind === "original" ? "Dinheiro liberado no empréstimo inicial" : "Dinheiro extra liberado", value: money(op.released), explanation: "Dinheiro realmente liberado ao cliente nesta operação. No empréstimo inicial, é o valor emprestado; na renovação ou renegociação, é somente o dinheiro adicional, sem a dívida transferida." },
  ];
  return <div className="relative border-l pl-4 pb-3 last:pb-0">
    <span aria-hidden="true" className={`absolute -left-1 top-3 h-2 w-2 rounded-full ${op.status === "open" || op.status === "overdue" ? "bg-primary" : "bg-muted-foreground"}`} />
    <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="h-auto w-full items-start justify-start gap-2 whitespace-normal px-0 py-1 text-left">
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-xs text-muted-foreground">{fmtDate(op.date)}</span>
        <span className="block text-sm font-medium">{op.initial ? "Ativo no início do acompanhamento" : KIND[op.kind]}</span>
        <Badge variant="outline" className="max-w-full whitespace-normal text-left text-[10px]">{situ(op)}</Badge>
        {op.imported && <span className="block text-[10px] text-muted-foreground">Contrato importado</span>}
      </span>
      {op.notes.length > 0 && <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-warning" aria-label="Informação incompleta" />}
      <ChevronDown className={`mt-1 h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
    </Button>
    {open && <div className="mt-2 space-y-2">
      <div className="divide-y">{amounts.map((a) => <div key={a.label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 py-2"><Label label={a.label} explanation={a.explanation} /><p className="break-words text-right text-sm font-semibold tabular-nums">{a.value}</p></div>)}</div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">{rows.map(([k,v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="break-words text-right tabular-nums">{v}</dd></div>)}</dl>
      {op.notes.map((n) => <p key={n} className="text-[11px] leading-snug text-muted-foreground">{n}</p>)}
    </div>}
  </div>;
}

function Cycle({ cycle: c, number, initialDates }: { cycle: ContractCycle; number: number; initialDates: Record<string, string> }) {
  const active = c.situation === "Ativo";
  const [open, setOpen] = useState(active);
  return <section className={`border-t py-3 ${active ? "border-primary" : "border-border"}`}>
    <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} className="h-auto w-full items-start justify-start gap-2 whitespace-normal px-0 py-1 text-left">
      <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Ciclo {number}</span><span className="block text-[11px] text-muted-foreground">Início {fmtDate(c.startDate)} · {c.ops.length} operação(ões)</span>{c.capitalReference && <span data-testid="cycle-capital-reference" className="block text-[11px] text-muted-foreground">Capital de referência: {c.capitalReference.value === null ? "Indisponível" : `${c.capitalReference.status === "parcial" ? "no mínimo " : ""}${formatCurrency(c.capitalReference.value)}`}</span>}</span>
      <Badge variant="outline" className={`max-w-[45%] whitespace-normal text-left text-[10px] ${active ? "border-primary text-primary" : ""}`}>{active ? "Ciclo ativo" : c.situation}</Badge>
      <ChevronDown className={`mt-1 h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
    </Button>
    {open && <div className="ml-1 mt-3">{c.ops.map((o) => <OpRow key={o.loanId} op={o} initialDate={initialDates[o.loanId]} />)}</div>}
  </section>;
}

export default function ContractsProfileView({ profile: p, inPeriod = false, initialDates = {} }: { profile: ContractsProfile; inPeriod?: boolean; initialDates?: Record<string, string> }) {
  const context = inPeriod ? "As quantidades consideram contratos iniciados no período selecionado; as situações são atuais." : "Considera o histórico do cliente ou o ciclo selecionado; as situações são atuais.";
  return <div className="space-y-3">
    <section className="border-b pb-3"><Label label={Object.keys(initialDates).length ? "Início dos contratos acompanhados" : "Data do primeiro empréstimo"} explanation="Início do relacionamento: data do primeiro empréstimo encontrado no histórico do cliente ou no ciclo selecionado. Não muda ao escolher um período. Se faltam contratos antigos, a data pode não representar o primeiro empréstimo que realmente existiu." /><p data-testid="c-start" className="mt-1 text-xl font-semibold tabular-nums">{fmtDate(p.relationshipStart)}</p></section>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <Stat label="Empréstimos iniciais" value={String(p.originals)} testId="c-orig" explanation="Contratos que iniciam um ciclo, sem contrato anterior vinculado. Renovações e renegociações não são novos empréstimos iniciais. Contratos cancelados ficam fora da contagem." />
      <Stat label={inPeriod ? "Iniciados no período e ainda ativos" : "Contratos ativos"} value={String(p.active)} testId="c-active" explanation={inPeriod ? "Contratos iniciados dentro do período selecionado que continuam ativos hoje, em dia ou atrasados. Não é a quantidade de contratos ativos naquela data passada." : "Contratos atualmente em aberto, em dia ou atrasados. Contratos encerrados ficam fora."} />
      <Stat label="Contratos quitados" value={String(p.settled)} testId="c-paid" explanation="Contratos quitados sem renovação ou renegociação: a dívida foi encerrada sem transferir saldo para outro contrato. Um contrato encerrado por renovação ou renegociação não entra nesta quantidade. As situações são atuais, mesmo ao selecionar um período passado." />
      <Stat label="Renovações" value={String(p.renewals)} testId="c-renew" explanation="Operações vinculadas a um contrato anterior como renovação. A dívida transferida não é pagamento nem dinheiro novo. Somente o dinheiro extra efetivamente liberado é dinheiro adicional." />
      <Stat label="Renegociações" value={String(p.renegotiations)} testId="c-reneg" explanation="Operações registradas como renegociação de um contrato anterior. São diferentes das renovações. Registros sem novo contrato vinculado continuam sinalizados nos avisos." />
    </div>
    <p className="text-[11px] leading-snug text-muted-foreground">{context}</p>
    {p.notes.map((n) => <p key={n} className="text-[11px] leading-snug text-muted-foreground">{n}</p>)}
    <p className="text-[11px] leading-snug text-muted-foreground">Saldo transferido do contrato anterior não é contado como dinheiro novo emprestado nem como dinheiro recebido.</p>
    <section aria-labelledby="contract-history-heading"><h2 id="contract-history-heading" className="mb-2 text-sm font-semibold">Histórico por ciclo</h2>
      {p.cycles.length === 0 ? <p className="py-3 text-sm text-muted-foreground">Nenhum contrato registrado.</p> : p.cycles.map((c,i) => <Cycle key={c.rootId} cycle={c} number={c.stableNumber ?? p.cycles.length-i} initialDates={initialDates} />)}
    </section>
  </div>;
}
