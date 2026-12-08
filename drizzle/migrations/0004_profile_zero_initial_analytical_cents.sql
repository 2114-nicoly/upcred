-- Pure analytical projection. Raw source rows remain inside the immutable JSON snapshot.
CREATE OR REPLACE FUNCTION public.profile_zero_initial_base(p_loan jsonb, p_installments jsonb, p_cash_proven boolean)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE
  principal numeric := (p_loan->>'amount')::numeric;
  total numeric := (p_loan->>'total_amount')::numeric;
  balance numeric := (p_loan->>'remaining_balance')::numeric;
  paid numeric; scheduled numeric; pending numeric; normalized jsonb;
  notes jsonb := '[]'::jsonb;
  reconciled boolean; split_proven boolean; cash numeric; interest numeric; recovered numeric;
BEGIN
  IF principal IS NULL OR total IS NULL OR balance IS NULL OR principal<0 OR total<0 OR balance<0
    OR principal >= 'Infinity'::numeric OR total >= 'Infinity'::numeric OR balance >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Base monetária inicial inválida; captura cancelada.';
  END IF;
  SELECT COALESCE(sum((i->>'paid_amount')::numeric),0),COALESCE(sum((i->>'amount')::numeric),0),
    COALESCE(sum((i->>'amount')::numeric-(i->>'paid_amount')::numeric),0)
  INTO paid,scheduled,pending FROM jsonb_array_elements(p_installments) i
  WHERE NOT (i->>'is_penalty')::boolean AND i->>'status' NOT IN ('cancelled','renegotiated');
  reconciled := total>=principal AND balance<=total AND jsonb_array_length(p_installments)>0
    AND abs(scheduled-total)<=0.00000001 AND abs(paid-(total-balance))<=0.00000001
    AND round(scheduled,2)=round(total,2) AND round(pending,2)=round(balance,2)
    AND round(scheduled,2)-round(paid,2)=round(balance,2)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_installments) i
      WHERE NOT (i->>'is_penalty')::boolean AND i->>'status' NOT IN ('cancelled','renegotiated')
        AND (i->>'paid_amount')::numeric>(i->>'amount')::numeric);
  IF NOT reconciled THEN notes := notes || jsonb_build_array('Saldo e parcelas não conciliados com segurança; não completar diferenças artificialmente.'); END IF;
  -- Round aggregate boundaries, never each recurring installment independently.
  -- Paid is one partition; pending starts at its raw aggregate boundary. Thus paid + pending = total.
  WITH regular AS (
    SELECT i, (i->>'paid_amount')::numeric AS p, (i->>'amount')::numeric-(i->>'paid_amount')::numeric AS n,
      row_number() OVER (ORDER BY i->>'due_date',(i->>'number')::integer,i->>'id') AS seq
    FROM jsonb_array_elements(p_installments) i
    WHERE NOT (i->>'is_penalty')::boolean AND i->>'status' NOT IN ('cancelled','renegotiated')
  ), boundaries AS (
    SELECT *,sum(p) OVER (ORDER BY seq) AS cp,sum(n) OVER (ORDER BY seq) AS cn FROM regular
  ), amounts AS (
    SELECT i,seq,round(cp,2)-round(cp-p,2) AS ap,
      round(paid+cn,2)-round(paid+cn-n,2) AS an FROM boundaries
  ), projection AS (
    SELECT i->>'id' AS id,jsonb_build_object('paid_amount',ap,'remaining_amount',an,'amount',ap+an) AS value
    FROM amounts WHERE NOT EXISTS (SELECT 1 FROM regular WHERE p<0 OR n<0)
  )
  SELECT COALESCE(jsonb_agg(i || jsonb_build_object('analytical_money',
    (SELECT value FROM projection WHERE id=i->>'id')) ORDER BY i->>'due_date',(i->>'number')::integer,i->>'id'),'[]'::jsonb)
    INTO normalized FROM jsonb_array_elements(p_installments) i;
  split_proven := reconciled AND p_cash_proven AND NOT COALESCE((p_loan->>'is_imported_ongoing')::boolean,false)
    AND p_loan->>'renewed_from_loan_id' IS NULL AND COALESCE((p_loan->>'amount_already_paid')::numeric,0)=0;
  IF split_proven THEN
    cash := round(total,2)-round(balance,2);
    interest := least(cash,round(total,2)-round(principal,2));
    recovered := cash-interest;
  ELSE notes := notes || jsonb_build_array('Valores baixados nas parcelas não comprovam dinheiro recebido nem sua divisão entre juros e capital.'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_installments) i
    WHERE (i->>'amount')::numeric<>round((i->>'amount')::numeric,2)
      OR (i->>'paid_amount')::numeric<>round((i->>'paid_amount')::numeric,2))
    OR principal<>round(principal,2) OR total<>round(total,2) OR balance<>round(balance,2) THEN
    notes := notes || jsonb_build_array('Frações de centavo preservadas na fonte; projeção analítica por limites acumulados.');
  END IF;
  RETURN jsonb_build_object('installments',normalized,'notes',notes,
    'initial_principal_remaining',CASE WHEN split_proven THEN round(principal,2)-recovered ELSE NULL END,
    'initial_interest_remaining',CASE WHEN split_proven THEN round(total,2)-round(principal,2)-interest ELSE NULL END,
    'financial_base',jsonb_build_object('precision_policy','cumulative_boundaries_v1','reconciled',reconciled,
      'contractual_principal',round(principal,2),'contractual_total',round(total,2),
      'contracted_interest',CASE WHEN total>=principal THEN round(total,2)-round(principal,2) ELSE NULL END,
      'remaining_balance',round(balance,2),'balance_reduction',CASE WHEN balance<=total THEN round(total,2)-round(balance,2) ELSE NULL END,
      'installment_paid_total',round(paid,2),'installment_remaining_total',round(scheduled,2)-round(paid,2),
      'regular_cash_received',cash,'interest_received',interest,'capital_recovered',recovered,
      'cash_evidence',CASE WHEN split_proven THEN 'proven' ELSE 'unavailable' END,
      'raw_schedule_difference',scheduled-total,'raw_paid_difference',paid-(total-balance),
      'precision_delta_total',round(total,2)-total,'precision_delta_balance',round(balance,2)-balance,
      'analytical_pending_difference',round(scheduled,2)-round(paid,2)-round(balance,2)),
    'behavioral_baseline',jsonb_build_object('prior_penalties',0,'evaluated_obligations',0,
      'punctuality_percentage',NULL,'evaluate_pre_zero',false,'activation_day_closed',false));
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_initial_base(jsonb,jsonb,boolean) FROM PUBLIC,anon,authenticated;
COMMENT ON FUNCTION public.profile_zero_initial_base(jsonb,jsonb,boolean) IS 'Pure initial analytical projection; no operational writes, no historical reconstruction; unknown cash split stays null.';
-- Only patch the analytical activation function; fail safely if its expected base changed.
DO $patch$
DECLARE definition text := pg_get_functiondef('public.activate_client_profile_zero(uuid,text,text)'::regprocedure);
BEGIN
  IF position($old$  v_notes jsonb;$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 1).'; END IF;
  definition := replace(definition,$old$  v_notes jsonb;$old$,$new$  v_notes jsonb;
  v_base jsonb;
  v_cash_proven boolean;$new$);
  IF position($old$ OR x.n <> round(x.n,2)$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 2).'; END IF;
  definition := replace(definition,$old$ OR x.n <> round(x.n,2)$old$,$new$$new$);
  IF position($old$Valores de parcelas ou multas sem precisão de centavos$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 3).'; END IF;
  definition := replace(definition,$old$Valores de parcelas ou multas sem precisão de centavos$old$,$new$Valores de parcelas ou multas inválidos$new$);
  IF position($old$INTO v_installments
    FROM public.installments$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 4).'; END IF;
  definition := replace(definition,$old$INTO v_installments
    FROM public.installments$old$,$new$,(SELECT proven FROM coverage) INTO v_installments,v_cash_proven
    FROM public.installments$new$);
  IF position($old$'Divisão inicial entre juros e capital desconhecida; não reconstruída.',$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 5).'; END IF;
  definition := replace(definition,$old$'Divisão inicial entre juros e capital desconhecida; não reconstruída.',$old$,$new$'Divisão inicial só disponível com cobertura financeira comprovada; sem reconstrução antiga.',$new$);
  IF position($old$    INSERT INTO public.client_profile_zero_contracts(activation_id$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 6).'; END IF;
  definition := replace(definition,$old$    INSERT INTO public.client_profile_zero_contracts(activation_id$old$,$new$    v_base := public.profile_zero_initial_base(v_condition->'loan',v_installments,v_cash_proven);
    v_notes := v_notes || (v_base->'notes');
    v_condition := v_condition || (v_base-'notes');
    INSERT INTO public.client_profile_zero_contracts(activation_id$new$);
  IF position($old$r.status,r.remaining_balance,r.amount,r.total_amount,$old$ IN definition)=0 THEN RAISE EXCEPTION 'Base analítica inesperada (trecho 7).'; END IF;
  definition := replace(definition,$old$r.status,r.remaining_balance,r.amount,r.total_amount,$old$,$new$r.status,round(r.remaining_balance,2),round(r.amount,2),round(r.total_amount,2),$new$);
  EXECUTE definition;
END;
$patch$;