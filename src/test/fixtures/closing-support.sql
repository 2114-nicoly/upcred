CREATE OR REPLACE FUNCTION public._assert_closing_consistency(p_admin uuid, p_worker uuid, p_cash_date date, p_opening numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Fechamento NÃO exige mais abertura + movimento do dia = Caixa Disponível.
  -- Diferenças vindas de outras datas são legítimas (dias fora da ordem).
  -- Mantém apenas a conferência REAL do ledger: saldo existe e
  -- available_cash = ledger_base_amount + soma líquida dos movimentos.
  PERFORM public._assert_open_cash_consistency(p_admin, p_worker);
END $function$;

CREATE OR REPLACE FUNCTION public._scope_open_cash(p_worker uuid, p_admin uuid)
 RETURNS TABLE(id uuid, cash_date date, status text, worker_id uuid, admin_id uuid, opening_balance numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT dc.id, dc.cash_date, dc.status, dc.worker_id, dc.admin_id,
         COALESCE(dc.opening_balance, 0)
    FROM public.daily_cash dc
   WHERE dc.status = 'open'
     AND dc.admin_id = p_admin
     AND dc.worker_id IS NOT DISTINCT FROM p_worker
   ORDER BY dc.cash_date ASC
   LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public._reopen_daily_cash_core(p_daily_cash_id uuid, p_reason text, p_request_id uuid, p_actor_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  dc record; v_open record;
BEGIN
  IF p_daily_cash_id IS NULL THEN
    RAISE EXCEPTION 'caixa não informado';
  END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'motivo da reabertura é obrigatório (mínimo 3 caracteres)';
  END IF;

  SELECT * INTO dc FROM public.daily_cash WHERE id = p_daily_cash_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'caixa não encontrado'; END IF;
  IF dc.admin_id IS NULL THEN RAISE EXCEPTION 'caixa sem empresa definida'; END IF;
  IF dc.worker_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.workers w
     WHERE w.id = dc.worker_id AND w.parent_admin_id = dc.admin_id
  ) THEN
    RAISE EXCEPTION 'escopo inválido: trabalhador não pertence à empresa do caixa';
  END IF;
  IF dc.status <> 'closed' THEN RAISE EXCEPTION 'caixa não está fechado'; END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(dc.admin_id::text || ':' || COALESCE(dc.worker_id::text, '-'), 0)
  );

  SELECT * INTO v_open FROM public._scope_open_cash(dc.worker_id, dc.admin_id);
  IF v_open.id IS NOT NULL THEN
    RAISE EXCEPTION 'Existe um caixa aberto em %. Finalize esse caixa antes de abrir outro.',
      to_char(v_open.cash_date, 'DD/MM/YYYY');
  END IF;

  UPDATE public.daily_cash
     SET status = 'open',
         closed_at = NULL,
         closed_by = NULL,
         counted_closing_balance = NULL,
         closing_difference = NULL,
         closing_note = NULL,
         close_origin = NULL,
         reopened_at = now(),
         reopened_by = p_actor_id,
         reopen_reason = trim(p_reason)
   WHERE id = p_daily_cash_id;

  INSERT INTO public.daily_events (
    cash_date, event_type, amount_in, amount_out, observation,
    origin, user_id, worker_id, admin_id
  ) VALUES (
    dc.cash_date, 'caixa_aberto', 0, 0,
    'Caixa reaberto: ' || trim(p_reason),
    'caixa', p_actor_id, dc.worker_id, dc.admin_id
  );

  PERFORM public.log_audit(
    'reabrir_caixa', 'cash', p_daily_cash_id, NULL,
    jsonb_build_object(
      'cash_date', dc.cash_date,
      'worker_id', dc.worker_id,
      'admin_id', dc.admin_id,
      'reason', trim(p_reason),
      'request_id', p_request_id
    ),
    trim(p_reason), dc.worker_id
  );

  RETURN p_daily_cash_id;
END $function$;

-- Guarda real de caixa único aberto por empresa + trabalhador.
CREATE OR REPLACE FUNCTION public.daily_cash_single_open_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_other date;
BEGIN
  IF NEW.status <> 'open' THEN RETURN NEW; END IF;
  IF NEW.admin_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.status = 'open'
     AND OLD.admin_id IS NOT DISTINCT FROM NEW.admin_id
     AND OLD.worker_id IS NOT DISTINCT FROM NEW.worker_id THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.admin_id::text || ':' || COALESCE(NEW.worker_id::text, '-'), 0)
  );

  SELECT dc.cash_date INTO v_other
    FROM public.daily_cash dc
   WHERE dc.status = 'open'
     AND dc.id <> NEW.id
     AND dc.admin_id = NEW.admin_id
     AND dc.worker_id IS NOT DISTINCT FROM NEW.worker_id
   ORDER BY dc.cash_date ASC
   LIMIT 1;

  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION 'Existe um caixa aberto em %. Finalize esse caixa antes de abrir outro.',
      to_char(v_other, 'DD/MM/YYYY') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $function$;
