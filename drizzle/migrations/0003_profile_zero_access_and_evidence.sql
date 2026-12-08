-- Some installations inherit broad default table privileges: narrow them explicitly.
REVOKE ALL ON public.client_profile_zero_activations, public.client_profile_zero_contracts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_profile_zero_activations, public.client_profile_zero_contracts TO authenticated;
GRANT ALL ON public.client_profile_zero_activations, public.client_profile_zero_contracts TO service_role;

CREATE OR REPLACE FUNCTION public.profile_zero_guard_insert() RETURNS trigger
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
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.initial_condition->'payment_evidence') e
      WHERE e->>'event_type'='pagamento' AND (e->>'reversed_at') IS NULL
        AND nullif(e->>'cash_movement_id','') IS NOT NULL
      GROUP BY e->>'cash_movement_id' HAVING count(*)>1
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(NEW.initial_condition->'payment_evidence') e
      WHERE e->>'event_type'='pagamento' AND (e->>'reversed_at') IS NULL
        AND nullif(e->'metadata'->>'operation_id','') IS NOT NULL
      GROUP BY e->'metadata'->>'operation_id' HAVING count(*)>1
    ) THEN
      RAISE EXCEPTION 'Evidências de pagamentos duplicadas; ativação inteira cancelada.' USING ERRCODE='22000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_guard_insert() FROM PUBLIC, anon, authenticated;
