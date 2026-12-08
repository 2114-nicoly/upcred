-- Analytical-only insert observer; no source mutation and no activation/backfill.
CREATE TABLE public.client_profile_zero_schedule (
  installment_id uuid PRIMARY KEY,
  activation_id uuid NOT NULL REFERENCES public.client_profile_zero_activations(id),
  admin_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  client_id uuid NOT NULL,
  loan_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  contract_reference jsonb NOT NULL,
  installment_reference jsonb NOT NULL
);
REVOKE ALL ON public.client_profile_zero_schedule FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_profile_zero_schedule TO authenticated;
GRANT ALL ON public.client_profile_zero_schedule TO service_role;
ALTER TABLE public.client_profile_zero_schedule ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_zero_schedule_read ON public.client_profile_zero_schedule
FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.clients c JOIN public.loans l ON l.client_id=c.id
    WHERE c.id=client_profile_zero_schedule.client_id AND l.id=client_profile_zero_schedule.loan_id
      AND c.admin_id=client_profile_zero_schedule.admin_id AND l.admin_id=c.admin_id
      AND (public.is_super_admin(auth.uid())
        OR (public.has_role(auth.uid(),'admin') AND c.admin_id=public.get_admin_id(auth.uid()))
        OR (c.worker_id=public.get_worker_id(auth.uid()) AND l.worker_id=c.worker_id
          AND client_profile_zero_schedule.worker_id=c.worker_id)))
);
CREATE INDEX profile_zero_schedule_client ON public.client_profile_zero_schedule(activation_id,client_id,loan_id);
CREATE TRIGGER profile_zero_schedule_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON public.client_profile_zero_schedule FOR EACH STATEMENT EXECUTE FUNCTION public.profile_zero_reject_mutation();

CREATE FUNCTION public.profile_zero_capture_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.client_profile_zero_activations%ROWTYPE; l public.loans%ROWTYPE;
BEGIN
  IF NEW.is_penalty THEN RETURN NEW; END IF;
  SELECT * INTO l FROM public.loans WHERE id=NEW.loan_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO a FROM public.client_profile_zero_activations WHERE admin_id=l.admin_id;
  IF NOT FOUND OR a.source_frontier->'loan_ids' @> jsonb_build_array(l.id) THEN RETURN NEW; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.clients c JOIN public.workers w ON w.id=l.worker_id
    WHERE c.id=l.client_id AND c.admin_id=l.admin_id AND c.worker_id=l.worker_id AND w.parent_admin_id=l.admin_id)
    THEN RETURN NEW; END IF;
  INSERT INTO public.client_profile_zero_schedule(installment_id,activation_id,admin_id,worker_id,client_id,loan_id,
    contract_reference,installment_reference)
  VALUES(NEW.id,a.id,l.admin_id,l.worker_id,l.client_id,l.id,
    jsonb_build_object('installment_count',l.installment_count,'total_amount',l.total_amount,'amount',l.amount,
      'remaining_balance',l.total_amount,'is_imported_ongoing',l.is_imported_ongoing),
    to_jsonb(NEW)||jsonb_build_object('reference_due_date',NEW.due_date))
  ON CONFLICT (installment_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_capture_schedule() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER profile_zero_schedule_capture AFTER INSERT ON public.installments
FOR EACH ROW EXECUTE FUNCTION public.profile_zero_capture_schedule();

CREATE FUNCTION public.profile_zero_schedule_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF current_user IS DISTINCT FROM (SELECT pg_get_userbyid(proowner) FROM pg_proc
    WHERE oid='public.profile_zero_capture_schedule()'::regprocedure) OR pg_trigger_depth()<2 THEN
    RAISE EXCEPTION 'Calendário analítico só pode ser capturado pela criação da parcela.' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_schedule_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER profile_zero_schedule_insert BEFORE INSERT ON public.client_profile_zero_schedule
FOR EACH ROW EXECUTE FUNCTION public.profile_zero_schedule_guard();

CREATE FUNCTION public.get_client_profile_zero(p_client_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c public.clients%ROWTYPE; a public.client_profile_zero_activations%ROWTYPE;
  uid uuid:=auth.uid(); worker uuid:=public.get_worker_id(auth.uid()); elevated boolean;
  loan_ids uuid[]; event_ids uuid[]; reneg_ids uuid[]; snapshots jsonb; schedules jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM public.clients WHERE id=p_client_id;
  elevated:=public.is_super_admin(uid) OR (public.has_role(uid,'admin') AND c.admin_id=public.get_admin_id(uid));
  IF c.id IS NULL OR NOT coalesce(elevated OR (c.worker_id=worker AND c.admin_id=public.get_admin_id(uid)),false) THEN
    RAISE EXCEPTION 'Sem permissão para visualizar este cliente.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO a FROM public.client_profile_zero_activations WHERE admin_id=c.admin_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(array_agg(id),'{}'::uuid[]) INTO loan_ids FROM public.loans
    WHERE client_id=c.id AND admin_id=c.admin_id AND (elevated OR worker_id=worker);
  SELECT coalesce(array_agg(id),'{}'::uuid[]) INTO event_ids FROM public.daily_events
    WHERE client_id=c.id AND admin_id=c.admin_id AND (elevated OR worker_id=worker);
  SELECT coalesce(array_agg(r.id),'{}'::uuid[]) INTO reneg_ids FROM public.loan_renegotiations r
    WHERE r.admin_id=c.admin_id AND r.original_loan_id=ANY(loan_ids);
  SELECT coalesce(jsonb_agg(jsonb_build_object('activation_id',s.activation_id,'admin_id',s.admin_id,
    'worker_id',l.worker_id,'client_id',s.client_id,'loan_id',s.loan_id,'evidence_notes',s.evidence_notes,
    'initial_condition',(s.initial_condition-'penalties'-'payment_evidence') || jsonb_build_object(
      'loan',((s.initial_condition->'loan')-'user_id'-'observation')||jsonb_build_object('worker_id',l.worker_id),
      'payment_evidence',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e->'id','event_type',e->'event_type',
        'amount_in',e->'amount_in','origin',e->'origin','reversed_at',e->'reversed_at','cash_date',e->'cash_date',
        'metadata',jsonb_build_object('affected_installments',e->'metadata'->'affected_installments',
          'renew_paid_amount',e->'metadata'->'renew_paid_amount','client_paid_amount',e->'metadata'->'client_paid_amount')))
        FROM jsonb_array_elements(s.initial_condition->'payment_evidence') e
        WHERE elevated OR (e->>'id')::uuid=ANY(event_ids)),'[]'),
      'financial_base',s.initial_condition->'financial_base' || CASE WHEN elevated OR NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(s.initial_condition->'payment_evidence') e
        WHERE e->>'event_type'='pagamento' AND NOT ((e->>'id')::uuid=ANY(event_ids))) THEN '{}'::jsonb
        ELSE '{"regular_cash_received":null,"interest_received":null,"capital_recovered":null,"cash_evidence":"unavailable","reconciled":false}'::jsonb END,
      'initial_principal_remaining',CASE WHEN elevated OR s.worker_id=worker THEN s.initial_condition->'initial_principal_remaining' ELSE 'null'::jsonb END,
      'initial_interest_remaining',CASE WHEN elevated OR s.worker_id=worker THEN s.initial_condition->'initial_interest_remaining' ELSE 'null'::jsonb END
    )) ORDER BY s.loan_id),'[]') INTO snapshots
    FROM public.client_profile_zero_contracts s JOIN public.loans l ON l.id=s.loan_id
    WHERE s.activation_id=a.id AND s.admin_id=c.admin_id AND s.client_id=c.id AND s.loan_id=ANY(loan_ids);
  WITH refs AS (
    SELECT loan_id, min(contract_reference::text)::jsonb AS contract,
      jsonb_agg(installment_reference ORDER BY (installment_reference->>'number')::integer,installment_id) AS installments,
      count(*) AS n, count(DISTINCT contract_reference) AS bases,
      count(DISTINCT installment_reference->>'number') AS numbers,
      min((installment_reference->>'number')::integer) AS first_number,
      max((installment_reference->>'number')::integer) AS last_number
    FROM public.client_profile_zero_schedule WHERE activation_id=a.id AND client_id=c.id
      AND admin_id=c.admin_id AND loan_id=ANY(loan_ids)
    GROUP BY loan_id
  ), projected AS (
    SELECT *, public.profile_zero_initial_base(contract,installments,false) AS base FROM refs
  )
  SELECT coalesce(jsonb_object_agg(loan_id::text,jsonb_build_object(
    'complete',coalesce(bases=1 AND n=(contract->>'installment_count')::integer AND numbers=n
      AND first_number=1 AND last_number=n AND NOT (contract->>'is_imported_ongoing')::boolean
      AND (base->'financial_base'->>'reconciled')::boolean
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(installments) i
        WHERE (i->>'paid_amount')::numeric<>0 OR i->>'status' IN ('cancelled','renegotiated')),false),
    'installments',base->'installments')),'{}') INTO schedules FROM projected;
  RETURN jsonb_build_object('activation',jsonb_build_object('id',a.id,'admin_id',a.admin_id,
    'activated_at',a.activated_at,'financial_date',a.financial_date,'source_frontier',jsonb_build_object(
      'loan_ids',coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(a.source_frontier->'loan_ids') x WHERE (x#>>'{}')::uuid=ANY(loan_ids)),'[]'),
      'event_states',coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(a.source_frontier->'event_states') x WHERE (x->>'id')::uuid=ANY(event_ids)),'[]'),
      'renegotiation_ids',coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(a.source_frontier->'renegotiation_ids') x WHERE (x#>>'{}')::uuid=ANY(reneg_ids)),'[]'))),
    'snapshots',snapshots,'schedules',schedules);
END;
$$;
REVOKE ALL ON FUNCTION public.get_client_profile_zero(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_client_profile_zero(uuid) TO authenticated;
COMMENT ON TABLE public.client_profile_zero_schedule IS 'Immutable analytical INSERT references for post-zero regular installments; no backfill or operational writes. Missing/inconsistent references remain unknown.';
COMMENT ON FUNCTION public.get_client_profile_zero(uuid) IS 'Read-only client-scoped context, checks current client and loan authorization; administrative activation/frontier remain private.';