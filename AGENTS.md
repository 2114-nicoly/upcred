# AGENTS.md

<!-- LOVABLE:BEGIN -->
- Activated payment profiles reuse frozen initial installments and the identity frontier in the behavioral builder; financial/contracts builders retain tracked full history, so initial presumptions never duplicate receipts or assign payment dates.
<!-- LOVABLE:END -->

## Regras

- Profile zero is analytical-only: freeze source identities under a write barrier, activate explicitly and immutably, with no operational writers or implicit activation. Preserve raw values; project cents by cumulative boundaries, require cash evidence for initial splits, and exclude pre-zero behavior.

- Renewal affordability uses the locked current cash balance plus actual renewal receipts minus released cash; defer movement synchronization until the transaction is complete and skip redundant balance writes so historical daily balances never decide affordability.

- Renewal interest-only previews stay local to NewLoanPage and use the existing interest-first allocation from loan totals and remaining balance; imported loans with conflicting accounting bases show unavailable rather than guessing, while renew_loan_tx remains the only writer.

- Administrative navigation reuses existing detail routes and access components; global cash links and scoped shortcuts remain distinct because scoped navigation must retain its confirmation and worker/company filters.

- Editable money uses `MoneyInput` and the `money-input` parser/formatter; keep raw text while focused and format on blur to preserve the caret, never parse ledger metadata through the text-input parser.

- `daily_events.observation` é texto descritivo exibido ao operador; nunca é fonte de valores. Todo valor financeiro de tela vem dos campos numéricos de `daily_events.metadata`, convertido com `Number()` e aceito apenas se finito e não negativo — o texto do banco usa formato "325.00" e relê-lo como número brasileiro viraria 32500.
- Todo registro de ação exibido em qualquer tela passa por `normalizeEvent` (src/lib/event-record.ts), que lê só `daily_events.metadata`/linhas congeladas — assim nomes, valores e significados ficam iguais em todas as telas e o histórico nunca é reconstruído pelo estado atual.
- Quitação (`settleLoan`) usa `register_payment_tx` com origem "quitacao" — mesma atomicidade e metadata do pagamento normal.

- Client search updates local input state immediately and persists `q` on blur; route identity excludes only `/clients`'s `q` parameter so URL persistence never remounts the search or its dialogs.

- Route renegotiation shortcuts reuse LoanDetailPage's opener, carry the selected date and return filters, and consume the action without remounting the loan detail so the existing dialog stays open.

- Client financial profile is computed only by `src/lib/client-financial-profile.ts` (read-only, cents): normal installment receipts split proportionally by each contract's composition, explicit interest-only and settlement receipts retain their own allocation, and successors inherit only pending principal. Initially tracked contracts use their own original principal as the analytical reference; absorbed balances never count as received or new capital, and missing bases yield "parcial"/"indisponivel" instead of guessed values.
- Imported prepaid loans are exact only when fully paid in cash (prepaid + received = total, no absorption), and successors with zero absorbed balance are computed independently; period cuts disable that reconstruction because its timing is unknown.
- Partial interest/capital splits expose per-indicator `min`/`max` bounds (proportional for known normal app payments, order-free only for pre-import amounts, absorbed principal propagated as a range); bounds are dropped in period cuts and never presented as exact values.
- Summary percentage text and per-R$100 interpretation share one presentation resolver; period views use the accumulated percentage's own confidence, not period capital/interest, because the percentage remains accumulated.
- Summary comparison receives the existing accumulated profile for the selected cycle; its presentation resolver scales bars to the larger amount and confirms excess only from exact receipts or a proven minimum against complete capital, never from period amounts.
- Summary indicators reuse the same Metric renderer for cards, compact rows and unframed percentage; confidence notes and clickable explanations stay shared so layout changes never drop information.
- Client punctuality is computed only by `src/lib/client-payment-profile.ts` (read-only): renewal-absorbed, cancelled, renegotiated and penalty installments are excluded, paid dates come from non-reversed payment events with `paid_at` fallback only for non-imported loans without successors, and unknown dates make punctuality partial rather than guessed.
- PaymentProfileView only presents `PaymentProfile`; the page passes period labels and the historical end date so current versus past state is explicit without recalculating payment indicators.
- ContractsProfileView renders existing cycle/operation data through local expansion state; active-cycle highlighting uses the supplied situation, and money labels never infer missing payments or links.
- Financial profile periods: capital counts by contract date, receipts by payment date only for reliable early payments (linked, detailed, registered after the contract), otherwise flagged; past-period payment tabs rebuild installment state with `stateAsOf` because current status would misstate history.
- Financial and payment profiles share `profileEventsAt` for reversal validity: historical cuts use the selected end date for both cumulative receipt bases; current/full views exclude reversed events, while debt and accumulated percentage/comparison remain explicitly current.
- Financial profile loads once through `fetchClientProfileData` (refetched on every open) and derives all tabs, cycles and periods in memory via the `build*` functions, so filters never re-query.
- Profile data coverage ("Sobre os dados deste cliente") is computed per client/cycle only by `src/lib/client-data-coverage.ts`: detailed-since is the first detailed payment after the last undetailed one (never before an import), never a global date; it does not feed financial calculations.
- Independent behavioral punctuality stays in `client-behavioral-punctuality.ts`, only in activated profiles; callers must prove full receipt coverage and original schedule/amounts, since current installment state cannot prove either. Only closed evaluable obligations enter its percentage; allocations are memory-only and never financial balances.
- Capital reference is the per-cycle maximum of the engine's real capital base (`capBase`) in `client-financial-profile.ts`, summed across roots; the percentage and comparison divide by it and Contratos reads it from the same builder per cycle, so re-lent recovered capital and absorbed interest never inflate the denominator.
