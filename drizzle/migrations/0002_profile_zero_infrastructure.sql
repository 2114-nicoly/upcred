-- Analytical infrastructure only. This migration does NOT call the activation function.
CREATE TABLE public.client_profile_zero_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL UNIQUE,
  activated_at timestamptz NOT NULL,
  financial_date date NOT NULL,
  financial_timezone text NOT NULL,
  activated_by uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version = 1),
  contract_count integer NOT NULL CHECK (contract_count >= 0),
  boundary_snapshot text NOT NULL,
  source_frontier jsonb NOT NULL CHECK (jsonb_typeof(source_frontier) = 'object'),
  UNIQUE (id, admin_id)
);
GRANT SELECT ON public.client_profile_zero_activations TO authenticated;
GRANT ALL ON public.client_profile_zero_activations TO service_role;
ALTER TABLE public.client_profile_zero_activations ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_zero_company_read ON public.client_profile_zero_activations
FOR SELECT TO authenticated USING (
  public.is_super_admin(auth.uid()) OR
  (public.has_role(auth.uid(), 'admin'::public.app_role) AND admin_id = public.get_admin_id(auth.uid()))
);

CREATE TABLE public.client_profile_zero_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activation_id uuid NOT NULL,
  admin_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  client_id uuid NOT NULL,
  loan_id uuid NOT NULL UNIQUE,
  activated_at timestamptz NOT NULL,
  financial_date date NOT NULL,
  initial_status text NOT NULL CHECK (initial_status IN ('open', 'overdue')),
  initial_balance numeric NOT NULL CHECK (initial_balance >= 0 AND initial_balance < 'Infinity'::numeric AND initial_balance = round(initial_balance, 2)),
  contractual_amount numeric NOT NULL CHECK (contractual_amount >= 0 AND contractual_amount < 'Infinity'::numeric AND contractual_amount = round(contractual_amount, 2)),
  contractual_total numeric NOT NULL CHECK (contractual_total >= 0 AND contractual_total < 'Infinity'::numeric AND contractual_total = round(contractual_total, 2)),
  initial_condition jsonb NOT NULL CHECK (jsonb_typeof(initial_condition) = 'object'),
  evidence_status text NOT NULL CHECK (evidence_status IN ('partial', 'unavailable')),
  evidence_notes jsonb NOT NULL CHECK (jsonb_typeof(evidence_notes) = 'array'),
  source_frontier jsonb NOT NULL CHECK (jsonb_typeof(source_frontier) = 'object'),
  FOREIGN KEY (activation_id, admin_id) REFERENCES public.client_profile_zero_activations(id, admin_id),
  UNIQUE (activation_id, loan_id)
);
GRANT SELECT ON public.client_profile_zero_contracts TO authenticated;
GRANT ALL ON public.client_profile_zero_contracts TO service_role;
ALTER TABLE public.client_profile_zero_contracts ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_zero_contract_read ON public.client_profile_zero_contracts
FOR SELECT TO authenticated USING (
  public.is_super_admin(auth.uid()) OR
  (
    EXISTS (SELECT 1 FROM public.loans l JOIN public.clients c ON c.id = l.client_id
      WHERE l.id = loan_id AND l.admin_id = client_profile_zero_contracts.admin_id
        AND c.admin_id = client_profile_zero_contracts.admin_id)
    AND (
      (public.has_role(auth.uid(), 'admin'::public.app_role) AND admin_id = public.get_admin_id(auth.uid())) OR
      (worker_id = public.get_worker_id(auth.uid()) AND admin_id = public.get_admin_id(auth.uid())
        AND EXISTS (SELECT 1 FROM public.loans l JOIN public.clients c ON c.id=l.client_id
          JOIN public.workers w ON w.id=l.worker_id
          WHERE l.id=loan_id AND l.worker_id=client_profile_zero_contracts.worker_id
            AND c.worker_id=client_profile_zero_contracts.worker_id AND w.parent_admin_id=client_profile_zero_contracts.admin_id))
    )
  )
);
CREATE INDEX profile_zero_contract_scope ON public.client_profile_zero_contracts(admin_id, worker_id, client_id);

CREATE FUNCTION public.profile_zero_reject_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Marco Zero é permanente e imutável.' USING ERRCODE='55000'; END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_reject_mutation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER profile_zero_activation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON public.client_profile_zero_activations FOR EACH STATEMENT EXECUTE FUNCTION public.profile_zero_reject_mutation();
CREATE TRIGGER profile_zero_contract_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
ON public.client_profile_zero_contracts FOR EACH STATEMENT EXECUTE FUNCTION public.profile_zero_reject_mutation();

-- Strict cents, never localized text or observations. Unknown/malformed metadata remains NULL.
CREATE FUNCTION public.profile_zero_json_money(v jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE n numeric;
BEGIN
  IF jsonb_typeof(v) NOT IN ('number', 'string') OR v IS NULL THEN RETURN NULL; END IF;
  IF (v #>> '{}') !~ '^[0-9]+([.][0-9]{1,2})?$' THEN RETURN NULL; END IF;
  n := (v #>> '{}')::numeric;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_json_money(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.activate_client_profile_zero(p_admin_id uuid, p_confirmation text,
  p_timezone text DEFAULT 'America/Sao_Paulo') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_activation public.client_profile_zero_activations%ROWTYPE;
  v_at timestamptz;
  v_date date;
  v_count integer;
  v_inserted integer := 0;
  v_frontier jsonb;
  v_installments jsonb;
  v_penalties jsonb;
  v_loans jsonb;
  v_events jsonb;
  v_condition jsonb;
  v_notes jsonb;
  v_old_timeout text := current_setting('lock_timeout');
  r record;
BEGIN
  IF v_uid IS NULL OR p_admin_id IS NULL OR p_confirmation IS DISTINCT FROM 'ATIVAR MARCO ZERO' THEN
    RAISE EXCEPTION 'Ativação exige autenticação e confirmação explícita.' USING ERRCODE='42501';
  END IF;
  IF NOT (public.is_super_admin(v_uid) OR (
    public.has_role(v_uid, 'admin'::public.app_role) AND public.get_worker_id(v_uid) IS NULL
    AND EXISTS (SELECT 1 FROM public.admins a WHERE a.id=p_admin_id AND a.auth_user_id=v_uid AND a.active)
  )) THEN RAISE EXCEPTION 'Sem permissão para ativar esta empresa.' USING ERRCODE='42501'; END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Ativação exige transação read committed.' USING ERRCODE='25001';
  END IF;
  IF p_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=p_timezone) THEN
    RAISE EXCEPTION 'Fuso horário inválido.';
  END IF;
  PERFORM set_config('lock_timeout', '5s', true);
  PERFORM pg_advisory_xact_lock(hashtextextended('upcred:profile-zero:' || p_admin_id::text, 0));
  SELECT * INTO v_activation FROM public.client_profile_zero_activations WHERE admin_id=p_admin_id;
  IF FOUND THEN
    PERFORM set_config('lock_timeout', v_old_timeout, true);
    RETURN jsonb_build_object('activation_id',v_activation.id,'activated_at',v_activation.activated_at,
      'financial_date',v_activation.financial_date,'contract_count',v_activation.contract_count,'already_active',true);
  END IF;

  -- Only acquired during explicit future activation. No triggers/writes on operational tables.
  -- A table write barrier also covers transactions already started, backdating and inserts/phantoms.
  -- The timeout aborts the whole activation rather than capturing an incomplete frontier.
  LOCK TABLE public.admins, public.audit_logs, public.cash_movements, public.clients,
    public.daily_events, public.installment_reschedules, public.installments,
    public.loan_renegotiations, public.loans, public.penalties, public.user_roles, public.workers IN SHARE MODE;
  IF NOT EXISTS (SELECT 1 FROM public.admins WHERE id=p_admin_id AND active) THEN
    RAISE EXCEPTION 'Empresa inexistente ou inativa.';
  END IF;
  IF NOT (public.is_super_admin(v_uid) OR (public.has_role(v_uid,'admin'::public.app_role)
    AND public.get_worker_id(v_uid) IS NULL AND EXISTS (SELECT 1 FROM public.admins WHERE id=p_admin_id AND auth_user_id=v_uid AND active))) THEN
    RAISE EXCEPTION 'Sem permissão para ativar esta empresa.' USING ERRCODE='42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.loans l LEFT JOIN public.clients c ON c.id=l.client_id LEFT JOIN public.workers w ON w.id=l.worker_id
    WHERE l.status IN ('open','overdue') AND (l.admin_id=p_admin_id OR c.admin_id=p_admin_id OR w.parent_admin_id=p_admin_id)
      AND (l.admin_id IS DISTINCT FROM p_admin_id OR c.admin_id IS DISTINCT FROM p_admin_id
        OR w.parent_admin_id IS DISTINCT FROM p_admin_id OR c.worker_id IS DISTINCT FROM l.worker_id OR w.id IS NULL)
  ) THEN RAISE EXCEPTION 'Contrato ativo com escopo inconsistente; nenhuma captura realizada.'; END IF;

  v_at := clock_timestamp();
  v_date := (v_at AT TIME ZONE p_timezone)::date;
  SELECT count(*) INTO v_count FROM public.loans WHERE admin_id=p_admin_id AND status IN ('open','overdue');
  -- Identity sets, not timestamp cutoffs: same-day/backdated writes remain unambiguous.
  -- Administrative-only manifest includes closed loans solely to distinguish existing from new contracts.
  SELECT jsonb_build_object(
    'loan_ids', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.loans WHERE admin_id=p_admin_id),'[]'::jsonb),
    'event_states', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'reversed_at',reversed_at,'reversal_event_id',reversal_event_id) ORDER BY id) FROM public.daily_events WHERE admin_id=p_admin_id),'[]'::jsonb),
    'movement_states', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'reversed_at',reversed_at,'reversal_movement_id',reversal_movement_id) ORDER BY id) FROM public.cash_movements WHERE admin_id=p_admin_id),'[]'::jsonb),
    'renegotiation_ids', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.loan_renegotiations WHERE admin_id=p_admin_id),'[]'::jsonb),
    'reschedule_ids', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.installment_reschedules WHERE admin_id=p_admin_id),'[]'::jsonb),
    'audit_ids', COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.audit_logs WHERE admin_id=p_admin_id),'[]'::jsonb)
  ) INTO v_frontier;
  INSERT INTO public.client_profile_zero_activations(admin_id,activated_at,financial_date,financial_timezone,
    activated_by,contract_count,boundary_snapshot,source_frontier)
  VALUES(p_admin_id,v_at,v_date,p_timezone,v_uid,v_count,pg_current_snapshot()::text,v_frontier)
  RETURNING * INTO v_activation;

  FOR r IN SELECT l.*, c.created_at AS client_registered_at,
    (SELECT min(l2.loan_date) FROM public.loans l2 WHERE l2.client_id=l.client_id AND l2.admin_id=p_admin_id) AS first_registered_loan_date
    FROM public.loans l JOIN public.clients c ON c.id=l.client_id
    WHERE l.admin_id=p_admin_id AND l.status IN ('open','overdue') ORDER BY l.worker_id,l.id
  LOOP
    IF EXISTS (SELECT 1 FROM public.installments i CROSS JOIN LATERAL (VALUES(i.amount),(i.paid_amount),(i.penalty_amount)) x(n)
      WHERE i.loan_id=r.id AND (x.n IS NULL OR x.n < 0 OR x.n >= 'Infinity'::numeric OR x.n <> round(x.n,2)))
      OR EXISTS (SELECT 1 FROM public.penalties p CROSS JOIN LATERAL (VALUES(p.amount),(p.paid_amount),(p.base_amount)) x(n)
        WHERE p.loan_id=r.id AND x.n IS NOT NULL AND (x.n < 0 OR x.n >= 'Infinity'::numeric OR x.n <> round(x.n,2))) THEN
      RAISE EXCEPTION 'Valores de parcelas ou multas sem precisão de centavos no contrato %.',r.id;
    END IF;
    IF EXISTS (SELECT 1 FROM public.daily_events e WHERE e.loan_id=r.id AND
      (e.admin_id IS DISTINCT FROM p_admin_id OR e.worker_id IS DISTINCT FROM r.worker_id OR e.client_id IS DISTINCT FROM r.client_id))
      OR EXISTS (SELECT 1 FROM public.cash_movements m WHERE m.loan_id=r.id AND
      (m.admin_id IS DISTINCT FROM p_admin_id OR m.worker_id IS DISTINCT FROM r.worker_id OR m.client_id IS DISTINCT FROM r.client_id)) THEN
      RAISE EXCEPTION 'Evidência com escopo inconsistente no contrato %.',r.id;
    END IF;
    -- Freeze the CURRENT schedule. Original dates remain informational, never used to reconstruct arrears.
    -- Evidence is conservative: only cash-linked, unreversed, fully reconciled regular payment details.
    WITH candidates AS (
      SELECT e.*, CASE WHEN jsonb_typeof(e.metadata->'affected_installments')='array'
        THEN e.metadata->'affected_installments' ELSE '[]'::jsonb END AS details
      FROM public.daily_events e JOIN public.cash_movements m ON m.id=e.cash_movement_id
      WHERE e.loan_id=r.id AND e.admin_id=p_admin_id AND e.worker_id=r.worker_id AND e.client_id=r.client_id
        AND e.event_type='pagamento' AND e.reversed_at IS NULL AND e.reverses_event_id IS NULL
        AND e.amount_in > 0 AND e.amount_out=0 AND e.cash_date <= v_date
        AND m.loan_id=r.id AND m.admin_id=p_admin_id AND m.worker_id=r.worker_id AND m.client_id=r.client_id
        AND m.type='recebimento_normal' AND m.reversed_at IS NULL AND m.reverses_movement_id IS NULL
        AND m.amount=e.amount_in AND public.profile_zero_json_money(e.metadata->'payment_amount')=e.amount_in
    ), valid_events AS (
      SELECT e.* FROM candidates e WHERE jsonb_array_length(details)>0
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(details) d WHERE
          public.profile_zero_json_money(d->'amount_applied') IS NULL
          OR NOT EXISTS (SELECT 1 FROM public.installments i WHERE i.loan_id=r.id AND NOT i.is_penalty AND i.id::text=d->>'installment_id'))
        AND (SELECT sum(public.profile_zero_json_money(d->'amount_applied')) FROM jsonb_array_elements(details) d)=e.amount_in
        AND (SELECT count(DISTINCT d->>'installment_id') FROM jsonb_array_elements(details) d)=jsonb_array_length(details)
    ), applications AS (
      SELECT e.id,e.cash_movement_id,e.cash_date,d->>'installment_id' AS installment_id,
        public.profile_zero_json_money(d->'amount_applied') AS applied
      FROM valid_events e CROSS JOIN LATERAL jsonb_array_elements(e.details) d
    ), coverage AS (
      SELECT NOT r.is_imported_ongoing AND r.renewed_from_loan_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.loan_renegotiations WHERE original_loan_id=r.id OR new_loan_id=r.id)
        AND COALESCE((SELECT sum(amount_in) FROM valid_events),0)=r.total_amount-r.remaining_balance
        AND COALESCE((SELECT sum(amount_in) FROM valid_events),0)=COALESCE((SELECT sum(paid_amount) FROM public.installments WHERE loan_id=r.id AND NOT is_penalty),0)
        AS proven
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(i) || jsonb_build_object(
      'reference_due_date',i.due_date,'pre_zero_arrears',i.due_date<v_date,
      'activation_day_open',i.due_date=v_date,
      'remaining_scheduled_amount',CASE WHEN i.paid_amount <= i.amount AND i.status NOT IN ('cancelled','renegotiated') THEN i.amount-i.paid_amount ELSE NULL END,
      'confirmed_advance_amount',CASE WHEN NOT i.is_penalty AND i.due_date>v_date AND (SELECT proven FROM coverage)
        AND COALESCE((SELECT sum(applied) FROM applications WHERE installment_id=i.id::text),0)=i.paid_amount
        THEN COALESCE((SELECT sum(applied) FROM applications WHERE installment_id=i.id::text AND cash_date<i.due_date),0) ELSE NULL END,
      'advance_evidence',COALESCE((SELECT jsonb_agg(jsonb_build_object('event_id',a.id,'movement_id',a.cash_movement_id,'financial_date',a.cash_date,'amount',a.applied) ORDER BY a.cash_date,a.id)
        FROM applications a WHERE a.installment_id=i.id::text AND a.cash_date<i.due_date AND a.applied>0),'[]'::jsonb)
    ) ORDER BY i.due_date,i.number,i.id),'[]'::jsonb) INTO v_installments
    FROM public.installments i WHERE i.loan_id=r.id;
    SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at,p.id),'[]'::jsonb) INTO v_penalties FROM public.penalties p WHERE p.loan_id=r.id;
    SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.created_at,e.id),'[]'::jsonb) INTO v_events FROM public.daily_events e WHERE e.loan_id=r.id;
    SELECT jsonb_build_object(
      'event_states',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'reversed_at',reversed_at,'reversal_event_id',reversal_event_id) ORDER BY id) FROM public.daily_events WHERE loan_id=r.id),'[]'::jsonb),
      'movement_states',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'reversed_at',reversed_at,'reversal_movement_id',reversal_movement_id) ORDER BY id) FROM public.cash_movements WHERE loan_id=r.id),'[]'::jsonb),
      'renegotiation_ids',COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.loan_renegotiations WHERE original_loan_id=r.id OR new_loan_id=r.id),'[]'::jsonb),
      'reschedule_ids',COALESCE((SELECT jsonb_agg(id ORDER BY id) FROM public.installment_reschedules WHERE loan_id=r.id),'[]'::jsonb)
    ) INTO v_loans;
    v_notes := jsonb_build_array('Saldo inicial não é dinheiro novo nem recebimento.',
      'Divisão inicial entre juros e capital desconhecida; não reconstruída.',
      'Calendário vigente congelado; atrasos anteriores não são avaliados.',
      'Dia da ativação permanece aberto para análise de pontualidade.',
      'Antecipação sem reconciliação completa permanece desconhecida.');
    IF r.is_imported_ongoing THEN v_notes := v_notes || jsonb_build_array('Importação: valores anteriores não demonstram datas de recebimento.'); END IF;
    IF jsonb_array_length(v_installments)=0 THEN v_notes := v_notes || jsonb_build_array('Calendário de parcelas ausente.'); END IF;
    v_condition := jsonb_build_object('loan',to_jsonb(r)-'client_registered_at'-'first_registered_loan_date',
      'client_registered_at',r.client_registered_at,'first_registered_loan_date',r.first_registered_loan_date,
      'first_tracked_contract_date',r.loan_date,'initial_principal_remaining',NULL,'initial_interest_remaining',NULL,
      'installments',v_installments,'penalties',v_penalties,'payment_evidence',v_events,
      'calendar_basis','current_at_activation','activation_day_closed',false);
    INSERT INTO public.client_profile_zero_contracts(activation_id,admin_id,worker_id,client_id,loan_id,activated_at,
      financial_date,initial_status,initial_balance,contractual_amount,contractual_total,initial_condition,evidence_status,evidence_notes,source_frontier)
    VALUES(v_activation.id,p_admin_id,r.worker_id,r.client_id,r.id,v_at,v_date,r.status,r.remaining_balance,r.amount,r.total_amount,
      v_condition,CASE WHEN jsonb_array_length(v_installments)=0 THEN 'unavailable' ELSE 'partial' END,v_notes,v_loans);
    v_inserted := v_inserted+1;
  END LOOP;
  IF v_inserted<>v_count THEN RAISE EXCEPTION 'Captura incompleta; ativação cancelada.'; END IF;
  PERFORM set_config('lock_timeout',v_old_timeout,true);
  RETURN jsonb_build_object('activation_id',v_activation.id,'activated_at',v_at,'financial_date',v_date,
    'contract_count',v_count,'already_active',false);
END;
$$;
REVOKE ALL ON FUNCTION public.activate_client_profile_zero(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activate_client_profile_zero(uuid,text,text) TO authenticated;
-- Only the activation's definer may insert, and contracts must belong to its still-open transaction.
-- No application role (including service_role) can append to a completed immutable capture.
CREATE FUNCTION public.profile_zero_guard_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE a public.client_profile_zero_activations%ROWTYPE; captured integer;
BEGIN
  IF current_user IS DISTINCT FROM (SELECT pg_get_userbyid(proowner) FROM pg_catalog.pg_proc
    WHERE oid='public.activate_client_profile_zero(uuid,text,text)'::regprocedure) THEN
    RAISE EXCEPTION 'Inserção permitida somente pela ativação administrativa.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='client_profile_zero_contracts' THEN
    SELECT * INTO a FROM public.client_profile_zero_activations WHERE id=NEW.activation_id AND admin_id=NEW.admin_id
      AND xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296);
    IF NOT FOUND OR NEW.activated_at IS DISTINCT FROM a.activated_at OR NEW.financial_date IS DISTINCT FROM a.financial_date THEN
      RAISE EXCEPTION 'Fotografia fora da transação inicial.' USING ERRCODE='55000';
    END IF;
    SELECT count(*) INTO captured FROM public.client_profile_zero_contracts WHERE activation_id=a.id;
    IF captured>=a.contract_count THEN RAISE EXCEPTION 'Captura já completa.' USING ERRCODE='55000'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_guard_insert() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER profile_zero_activation_insert BEFORE INSERT ON public.client_profile_zero_activations
FOR EACH ROW EXECUTE FUNCTION public.profile_zero_guard_insert();
CREATE TRIGGER profile_zero_contract_insert BEFORE INSERT ON public.client_profile_zero_contracts
FOR EACH ROW EXECUTE FUNCTION public.profile_zero_guard_insert();
COMMENT ON TABLE public.client_profile_zero_activations IS 'Analytical-only permanent company boundary. Empty until explicitly activated; identity frontier is administrative-only.';
COMMENT ON TABLE public.client_profile_zero_contracts IS 'Immutable analytical opening condition, not a financial ledger. No FK to operational tables, no reconstructed historical interest/capital.';
COMMENT ON FUNCTION public.activate_client_profile_zero(uuid,text,text) IS 'Explicit future activation only. Never called by migration/UI. Takes short global SHARE locks on source tables; retry entire transaction on timeout/deadlock.';
