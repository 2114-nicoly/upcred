-- Disposable source schema: no production connection, operational functions or financial writes.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $$;
-- Reproduce broad managed defaults so narrowing privileges is actually exercised.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated,anon,service_role;
CREATE SCHEMA auth;
CREATE TYPE public.app_role AS ENUM ('admin','operador','trabalhador','super_admin');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('test.user_id',true),'')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon, service_role;
CREATE TABLE admins(id uuid PRIMARY KEY, auth_user_id uuid, active boolean DEFAULT true);
CREATE TABLE workers(id uuid PRIMARY KEY, auth_user_id uuid, parent_admin_id uuid);
CREATE TABLE user_roles(user_id uuid, role app_role);
CREATE TABLE clients(id uuid PRIMARY KEY, admin_id uuid, worker_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE loans(id uuid PRIMARY KEY, client_id uuid, admin_id uuid, worker_id uuid, status text,
  amount numeric DEFAULT 100, total_amount numeric DEFAULT 120, remaining_balance numeric DEFAULT 120,
  installment_count integer DEFAULT 2, payment_type text DEFAULT 'daily', interest_type text DEFAULT 'percentage',
  interest_value numeric DEFAULT 20, loan_date date DEFAULT current_date-10, first_due_date date DEFAULT current_date-9,
  is_imported_ongoing boolean DEFAULT false, imported_at timestamptz, amount_already_paid numeric DEFAULT 0,
  initial_remaining_balance numeric, renewed_from_loan_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE installments(id uuid PRIMARY KEY, loan_id uuid, number integer, amount numeric DEFAULT 60,
  paid_amount numeric DEFAULT 0, penalty_amount numeric DEFAULT 0, due_date date, original_due_date date,
  is_penalty boolean DEFAULT false, status text DEFAULT 'pending', paid_at timestamptz);
CREATE TABLE penalties(id uuid PRIMARY KEY, loan_id uuid, installment_id uuid, amount numeric,
  paid_amount numeric DEFAULT 0, base_amount numeric, cancelled_at timestamptz, paid boolean DEFAULT false,
  created_at timestamptz DEFAULT now());
CREATE TABLE daily_events(id uuid PRIMARY KEY, loan_id uuid, client_id uuid, admin_id uuid, worker_id uuid,
  cash_movement_id uuid, cash_date date DEFAULT current_date, created_at timestamptz DEFAULT now(),
  event_type text DEFAULT 'pagamento', amount_in numeric DEFAULT 20, amount_out numeric DEFAULT 0,
  origin text DEFAULT 'rota', observation text, metadata jsonb DEFAULT '{}', reversed_at timestamptz,
  reverses_event_id uuid, reversal_event_id uuid);
CREATE TABLE cash_movements(id uuid PRIMARY KEY, loan_id uuid, client_id uuid, admin_id uuid, worker_id uuid,
  cash_date date DEFAULT current_date, created_at timestamptz DEFAULT now(), amount numeric DEFAULT 20,
  type text DEFAULT 'recebimento_normal', reversed_at timestamptz, reverses_movement_id uuid, reversal_movement_id uuid);
CREATE TABLE loan_renegotiations(id uuid PRIMARY KEY, admin_id uuid, original_loan_id uuid, new_loan_id uuid,
  absorbed_from_new numeric, created_at timestamptz DEFAULT now());
CREATE TABLE installment_reschedules(id uuid PRIMARY KEY, admin_id uuid, loan_id uuid);
CREATE TABLE audit_logs(id uuid PRIMARY KEY, admin_id uuid);
CREATE FUNCTION has_role(u uuid,r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=u AND role=r)
$$;
CREATE FUNCTION is_super_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT has_role(u,'super_admin')
$$;
CREATE FUNCTION get_worker_id(u uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT id FROM workers WHERE auth_user_id=u LIMIT 1
$$;
CREATE FUNCTION get_admin_id(u uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT coalesce((SELECT id FROM admins WHERE auth_user_id=u LIMIT 1),(SELECT parent_admin_id FROM workers WHERE auth_user_id=u LIMIT 1))
$$;
GRANT SELECT ON admins,workers,clients,loans,user_roles TO authenticated;
INSERT INTO admins VALUES
 ('10000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',true),
 ('10000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000002',true);
INSERT INTO workers VALUES
 ('20000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001'),
 ('20000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001'),
 ('20000000-0000-0000-0000-000000000003','b0000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002');
INSERT INTO user_roles VALUES
 ('a0000000-0000-0000-0000-000000000001','admin'),('a0000000-0000-0000-0000-000000000002','admin'),
 ('b0000000-0000-0000-0000-000000000001','trabalhador'),('b0000000-0000-0000-0000-000000000002','trabalhador'),
 ('b0000000-0000-0000-0000-000000000003','trabalhador'),('c0000000-0000-0000-0000-000000000001','super_admin');
INSERT INTO clients(id,admin_id,worker_id) SELECT
  ('30000000-0000-0000-0000-00000000000'||n)::uuid,
  ('10000000-0000-0000-0000-00000000000'||CASE WHEN n=3 THEN 2 ELSE 1 END)::uuid,
  ('20000000-0000-0000-0000-00000000000'||n)::uuid FROM generate_series(1,3) n;
INSERT INTO loans(id,client_id,admin_id,worker_id,status) SELECT
  ('40000000-0000-0000-0000-00000000000'||n)::uuid,id,admin_id,worker_id,
  CASE WHEN n=2 THEN 'overdue' ELSE 'open' END FROM clients CROSS JOIN LATERAL
  (SELECT right(id::text,1)::integer n) x;
INSERT INTO loans(id,client_id,admin_id,worker_id,status) SELECT
  '40000000-0000-0000-0000-000000000004',client_id,admin_id,worker_id,'paid' FROM loans LIMIT 1;
INSERT INTO installments(id,loan_id,number,due_date,original_due_date) SELECT
  ('50000000-0000-0000-0000-00000000000'||n)::uuid,
  ('40000000-0000-0000-0000-00000000000'||n)::uuid,1,current_date+5,current_date-5
  FROM generate_series(1,3) n;