import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * Fechamento do caixa: a referência oficial é o Caixa Disponível Atual,
 * conciliado com o ledger. A apuração histórica da data (abertura + movimentos
 * da data) fica gravada à parte e nunca bloqueia o fechamento.
 */
export const worker = "00000000-0000-0000-0000-000000000002";
export const admin = "00000000-0000-0000-0000-000000000003";
const DAY = "2026-12-19";

const DIR = resolve(process.cwd(), "drizzle/migrations");
const closingSql = process.env.CLOSING_SQL
  ? readFileSync(process.env.CLOSING_SQL, "utf8")
  : readdirSync(DIR).filter(f => f.endsWith(".sql")).sort().reverse()
      .map(f => readFileSync(resolve(DIR, f), "utf8"))
      .find(s => s.includes("'closing_reference'"))!;
const ledgerFns = readFileSync("src/test/fixtures/renewal-cash-functions.sql", "utf8");
const support = readFileSync("src/test/fixtures/closing-support.sql", "utf8");

export async function setup(opening = 900) {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${worker}'::uuid $$;
    CREATE TABLE workers(id uuid PRIMARY KEY, parent_admin_id uuid);
    CREATE TABLE loans(id uuid); CREATE TABLE clients(id uuid); CREATE TABLE installments(id uuid); CREATE TABLE penalties(id uuid);
    CREATE TABLE daily_cash(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cash_date date, worker_id uuid, admin_id uuid,
      status text, opening_balance numeric, total_in numeric, total_out numeric, total_received numeric,
      total_penalty_received numeric, total_lent numeric, total_manual_in numeric, total_manual_out numeric,
      total_not_paid_count int, total_items_treated int, total_events_count int, expected_closing_balance numeric,
      counted_closing_balance numeric, closing_difference numeric, closing_note text, close_origin text,
      closed_at timestamptz, closed_by uuid, reopened_at timestamptz, reopened_by uuid, reopen_reason text);
    CREATE TABLE cash_balance(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), worker_id uuid, admin_id uuid,
      available_cash numeric, ledger_base_amount numeric, money_lent numeric DEFAULT 0,
      interest_receivable numeric DEFAULT 0, penalty_receivable numeric DEFAULT 0, updated_at timestamptz);
    CREATE TABLE cash_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type text, amount numeric, client_id uuid,
      loan_id uuid, observation text, cash_date date, user_id uuid, worker_id uuid, admin_id uuid, daily_event_id uuid,
      reversed_at timestamptz, reversal_movement_id uuid, reverses_movement_id uuid);
    CREATE TABLE daily_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cash_date date, event_type text, client_id uuid,
      loan_id uuid, amount_in numeric DEFAULT 0, amount_out numeric DEFAULT 0, observation text, origin text,
      cash_movement_id uuid, metadata jsonb, user_id uuid, worker_id uuid, admin_id uuid,
      reversed_at timestamptz, reversal_event_id uuid, reverses_event_id uuid);
    CREATE TABLE daily_cash_snapshots(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), daily_cash_id uuid, cash_date date,
      worker_id uuid, admin_id uuid, closed_at timestamptz, closed_by uuid, version int, reopen_reason text, payload jsonb);
    CREATE TABLE audit_logs(action_type text, entity_id uuid, new_value jsonb, created_at timestamptz DEFAULT now());
    CREATE FUNCTION log_audit(text,text,uuid,jsonb,jsonb,text,uuid) RETURNS void LANGUAGE sql
      AS $$ INSERT INTO audit_logs(action_type, entity_id, new_value) VALUES ($1,$3,$5) $$;
    CREATE FUNCTION build_daily_cash_snapshot_v2(uuid) RETURNS jsonb LANGUAGE sql
      AS $$ SELECT jsonb_build_object('totals', jsonb_build_object('opening_balance',
        (SELECT opening_balance FROM daily_cash WHERE id = $1)), 'daily_summary', '{}'::jsonb) $$;
  `);
  await db.exec(ledgerFns);
  await db.exec(support);
  await db.exec(closingSql);
  await db.exec(`
    CREATE TRIGGER derive BEFORE UPDATE ON cash_balance FOR EACH ROW EXECUTE FUNCTION cash_balance_derive_available();
    CREATE CONSTRAINT TRIGGER trg_cash_movements_sync_balance AFTER INSERT OR UPDATE OR DELETE ON cash_movements
      DEFERRABLE INITIALLY IMMEDIATE FOR EACH ROW EXECUTE FUNCTION cash_movements_sync_balance();
    INSERT INTO workers VALUES('${worker}','${admin}');
    INSERT INTO cash_balance(worker_id,admin_id,available_cash,ledger_base_amount) VALUES('${worker}','${admin}',0,0);
    INSERT INTO daily_cash(cash_date,worker_id,admin_id,status,opening_balance) VALUES('${DAY}','${worker}','${admin}','open',${opening});
  `);
  return db;
}

export const move = (db: PGlite, date: string, amount: number, extra = "") =>
  db.exec(`INSERT INTO cash_movements(type,amount,cash_date,worker_id,admin_id${extra ? ",id,reversed_at,reversal_movement_id,reverses_movement_id" : ""})
    VALUES('${amount >= 0 ? "recebimento_normal" : "saida_manual"}',${amount},'${date}','${worker}','${admin}'${extra})`);
export const available = async (db: PGlite) =>
  Number((await db.query<{ a: string }>(`SELECT available_cash a FROM cash_balance`)).rows[0].a);
const cashId = async (db: PGlite) =>
  (await db.query<{ id: string }>(`SELECT id FROM daily_cash WHERE cash_date='${DAY}'`)).rows[0].id;
const close = async (db: PGlite, counted: number | null, note: string | null = null) =>
  db.query(`SELECT _close_daily_cash_core($1,$2,$3,'manual',NULL)`, [await cashId(db), counted, note]);
const row = async (db: PGlite) => (await db.query<any>(`SELECT * FROM daily_cash WHERE cash_date='${DAY}'`)).rows[0];
const totals = async (db: PGlite, version = 1) =>
  (await db.query<any>(`SELECT payload->'totals' t FROM daily_cash_snapshots WHERE version=${version}`)).rows[0].t;

/** Caso real de 19/12/2026: abertura defasada em R$ 2.292,50 (um dia fora da cadeia). */
async function realCase() {
  const db = await setup(900);
  await move(db, "2026-12-16", 2292.5);
  await move(db, "2026-12-17", 900);
  await move(db, DAY, 555);
  await move(db, DAY, -2802.5);
  return db;
}

describe("fechamento usa o Caixa Disponível Atual conciliado", { timeout: 30000 }, () => {
  it("caixa atual positivo com apuração histórica negativa fecha normalmente", async () => {
    const db = await realCase();
    expect(await available(db)).toBe(945);
    const basis = (await db.query<any>(`SELECT get_closing_basis($1) b`, [await cashId(db)])).rows[0].b;
    expect(basis.historic_expected).toBe(-1347.5);
    expect(basis.closing_reference).toBe(945);

    await close(db, 945);
    const dc = await row(db);
    expect(dc.status).toBe("closed");
    expect(Number(dc.expected_closing_balance)).toBe(945);
    expect(Number(dc.counted_closing_balance)).toBe(945);
    expect(Number(dc.closing_difference)).toBe(0);
    const t = await totals(db);
    expect(t.available_cash_at_close).toBe(945);
    expect(t.final_cash).toBe(945);
    expect(t.historic_expected).toBe(-1347.5);
    expect(t.historic_day_net).toBe(-2247.5);
    expect(t.day_net).toBeDefined();
    expect(t.other_dates_difference).toBe(2292.5);
    expect(await available(db)).toBe(945);
  });

  it("diferença do contado é medida contra o caixa atual e exige observação", async () => {
    const db = await realCase();
    await expect(close(db, 900)).rejects.toThrow(/observação/);
    await close(db, 900, "faltaram 45");
    expect(Number((await row(db)).closing_difference)).toBe(-45);
    expect(await available(db)).toBe(945);
  });

  it("caixa realmente negativo continua bloqueado", async () => {
    const db = await realCase();
    // Saldo legado negativo, porém conciliado (base + movimentos = disponível).
    await db.exec(`ALTER TABLE cash_balance DISABLE TRIGGER derive;
      UPDATE cash_balance SET ledger_base_amount = -1000, available_cash = -55;`);
    expect(await available(db)).toBe(-55);
    await expect(close(db, 0)).rejects.toThrow(/Caixa Disponível está negativo/);
    expect((await row(db)).status).toBe("open");
  });

  it("caixa não conciliado com o ledger continua bloqueado", async () => {
    const db = await realCase();
    await db.exec(`ALTER TABLE cash_balance DISABLE TRIGGER derive; UPDATE cash_balance SET available_cash = 1500;`);
    await expect(close(db, 1500)).rejects.toThrow(/não corresponde/);
    expect((await row(db)).status).toBe("open");
  });

  it("fechamento fora da ordem cronológica não altera o saldo nem desconta de novo", async () => {
    const db = await realCase();
    await move(db, "2026-12-21", 100);
    expect(await available(db)).toBe(1045);
    await close(db, 1045);
    const t = await totals(db);
    expect(t.historic_close).toBe(true);
    expect(t.after_date_net).toBe(100);
    expect(t.available_cash_at_close).toBe(1045);
    expect(t.historic_expected).toBe(-1347.5);
    expect(await available(db)).toBe(1045);
    expect(Number((await db.query<any>(`SELECT count(*) n FROM cash_movements`)).rows[0].n)).toBe(5);
  });

  it("estorno com contrapartida tem efeito líquido zero na referência", async () => {
    const db = await realCase();
    const a = "00000000-0000-0000-0000-0000000000a1", b = "00000000-0000-0000-0000-0000000000b1";
    await move(db, DAY, 200, `,'${a}',NULL,NULL,NULL`);
    await move(db, DAY, -200, `,'${b}',NULL,NULL,'${a}'`);
    await db.exec(`UPDATE cash_movements SET reversed_at = now(), reversal_movement_id = '${b}' WHERE id = '${a}'`);
    expect(await available(db)).toBe(945);
    await close(db, 945);
    const t = await totals(db);
    expect(t.available_cash_at_close).toBe(945);
    expect(t.historic_expected).toBe(-1347.5);
  });

  it("reabrir e fechar de novo preserva saldo, movimentos e o snapshot anterior", async () => {
    const db = await realCase();
    await close(db, 945);
    const first = JSON.stringify(await totals(db, 1));
    await db.query(`SELECT _reopen_daily_cash_core($1,'conferir',NULL,NULL)`, [await cashId(db)]);
    expect((await row(db)).status).toBe("open");
    expect(await available(db)).toBe(945);
    await move(db, DAY, 55);
    await close(db, 1000);
    expect(JSON.stringify(await totals(db, 1))).toBe(first);
    const t2 = await totals(db, 2);
    expect(t2.available_cash_at_close).toBe(1000);
    expect(t2.historic_expected).toBe(-1292.5);
    expect(await available(db)).toBe(1000);
    expect(Number((await db.query<any>(`SELECT count(*) n FROM cash_movements`)).rows[0].n)).toBe(5);
  });

  it("a regra antiga de bloqueio pelo saldo histórico não existe mais", () => {
    const body = closingSql.replace(/--.*$/gm, "");
    expect(body).not.toContain("IF v_base < 0");
    expect(body).toContain("IF v_available < 0 THEN");
    expect(body).toContain("_assert_closing_consistency");
    expect(body).not.toContain("UPDATE public.cash_balance");
  });
});
