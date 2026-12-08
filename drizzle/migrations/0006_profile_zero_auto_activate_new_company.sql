CREATE OR REPLACE FUNCTION public.profile_zero_auto_activate_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_at timestamptz := clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.client_profile_zero_activations WHERE admin_id=NEW.id) THEN
    INSERT INTO public.client_profile_zero_activations(admin_id,activated_at,financial_date,financial_timezone,
      activated_by,contract_count,boundary_snapshot,source_frontier)
    VALUES(NEW.id,v_at,(v_at AT TIME ZONE 'America/Sao_Paulo')::date,'America/Sao_Paulo',
      coalesce(auth.uid(),NEW.created_by,NEW.id),0,pg_current_snapshot()::text,
      jsonb_build_object('origin','company_creation','note','Nova empresa sem contratos anteriores'));
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.profile_zero_auto_activate_company() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER profile_zero_auto_activate_company AFTER INSERT ON public.admins
FOR EACH ROW EXECUTE FUNCTION public.profile_zero_auto_activate_company();