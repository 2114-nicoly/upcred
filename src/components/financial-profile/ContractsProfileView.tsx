import { useState } from "react";
import { ChevronDown, AlertTriangle } from "lucide-react";
import type { ContractsProfile, ContractOp } from "@/lib/client-contracts-profile";
import { formatCurrency } from "@/lib/loan-utils";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

const KIND = { original: "Empréstimo original", renovacao: "Renovação", renegociacao: "Renegociação" } as const;
const STATUS: Record<string, string> = { open: "Ativo", overdue: "Atrasado", paid: "Quitado", cancelled: "Cancelado", renegotiated: "Renegociado", renewed: "Renovado" };
const fmtDate = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR") : "Indisponível");
const situ = (op: ContractOp) => op.closedBy === "renovacao" ? "Encerrado por renovação" : op.closedBy === "renegociacao" ? "Encerrado por renegociação" : STATUS[op.status] ?? op.status;
const money = (v: number | null) => (v === null ? "Não registrado" : formatCurrency(v));

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <Card><CardContent className="p-3">
      <p className="text-[11px] leading-tight text-muted-foreground">{label}</p>
      <p data-testid={testId} className="mt-1 text-base font-semibold tabular-nums">{value}</p>
    </CardContent></Card>
  );
}

function OpRow({ op }: { op: ContractOp }) {
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [
    ["Data", fmtDate(op.date)],
    ["Valor contratado", money(op.contracted)],
    ["Juros contratados", money(op.interest)],
    ["Pago na operação", op.kind === "original" ? "—" : money(op.paid)],
    ["Saldo absorvido", money(op.absorbed)],
    ["Dinheiro liberado", money(op.released)],
    ["Situação", situ(op)],
  ];
  return (
    <div className="rounded-md border">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{KIND[op.kind]}</span>
          <span className="ml-2 text-xs text-muted-foreground">{fmtDate(op.date)}</span>
        </span>
        {op.notes.length > 0 && <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-label="Informação incompleta" />}
        <Badge variant="outline" className="text-[10px]">{situ(op)}</Badge>
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="border-t px-3 py-2 text-xs">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
            {rows.map(([k, v]) => (<div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>))}
          </dl>
          {op.notes.map((n) => <p key={n} className="mt-1 text-[11px] text-amber-700">{n}</p>)}
        </div>
      )}
    </div>
  );
}

export default function ContractsProfileView({ profile: p, inPeriod = false }: { profile: ContractsProfile; inPeriod?: boolean }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Início do relacionamento" value={fmtDate(p.relationshipStart)} testId="c-start" />
        <Stat label="Empréstimos originais" value={String(p.originals)} testId="c-orig" />
        <Stat label={inPeriod ? "Iniciados no período e ainda ativos" : "Ativos"} value={String(p.active)} testId="c-active" />
        <Stat label="Quitados (sem renovação)" value={String(p.settled)} testId="c-paid" />
        <Stat label="Renovações" value={String(p.renewals)} testId="c-renew" />
        <Stat label="Renegociações" value={String(p.renegotiations)} testId="c-reneg" />
      </div>
      {p.notes.map((n) => <p key={n} className="text-[11px] text-amber-700">{n}</p>)}
      <p className="text-[11px] text-muted-foreground">Saldo absorvido não é contado como capital novo nem como dinheiro recebido.</p>
      {p.cycles.length === 0 ? (
        <Card><CardContent className="p-4 text-sm text-muted-foreground">Nenhum contrato registrado.</CardContent></Card>
      ) : p.cycles.map((c, i) => (
        <Card key={c.rootId}><CardContent className="space-y-2 p-3">
          <p className="text-xs font-semibold">Ciclo {p.cycles.length - i} · {c.ops.length} operação(ões)</p>
          {c.ops.map((o) => <OpRow key={o.loanId} op={o} />)}
        </CardContent></Card>
      ))}
    </div>
  );
}
