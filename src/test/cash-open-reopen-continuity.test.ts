import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { setup as closingSetup, worker, admin, move, available } from "./closing-current-cash-reference.test";

/**
 * Abertura, reabertura e fechamento fora da ordem cronológica: nenhuma dessas
 * ações altera o dinheiro disponível; cada movimentação (inclusive retroativa)
 * conta exatamente uma vez; só existe um caixa aberto por empresa + trabalhador.
 */
const DIR = resolve(process.cwd(), "drizzle/migrations");
const openSql = process.env.OPEN_SQL
  ? readFileSync(process.env.OPEN_SQL, "utf8")
  : readdirSync(DIR).filter(f => f.endsWith(".sql")).sort().reverse()
      .map(f => readFileSync(resolve(DIR, f), "utf8"))
      .find(s => s.includes("FUNCTION public.open_daily_cash"))!;

const OLD = "2026-12-10", OLDER = "2026-12-05", SEED = "2026-12-19";

/** Banco isolado com saldo de R$ 1.000 e nenhum caixa aberto. */
async function setup() {
  const db = await closingSetup(0);
  await db.exec(`
    ALTER TABLE daily_cash ADD COLUMN opened_at timestamptz, ADD COLUMN opened_by uuid, ADD COLUMN user_id uuid,
      ADD COLUMN cancelled_at timestamptz, ADD COLUMN cancelled_by uuid, ADD COLUMN cancellation_reason text;
    CREATE TYPE app_role AS ENUM ('admin','trabalhador','super_admin');
    CREATE TABLE test_ctx(is_admin boolean); INSERT INTO test_ctx VALUES(false);
    CREATE FUNCTION is_super_admin(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
    CREATE FUNCTION has_role(uuid, app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT is_admin FROM test_ctx $$;
    CREATE FUNCTION get_admin_id(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN is_admin THEN '${admin}'::uuid END FROM test_ctx $$;
    CREATE FUNCTION get_worker_id(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN NOT is_admin THEN '${worker}'::uuid END FROM test_ctx $$;
  `);
  await db.exec(openSql);
  await db.exec(`
    CREATE TRIGGER daily_cash_single_open_guard_trg BEFORE INSERT OR UPDATE OF status, worker_id, admin_id ON daily_cash
      FOR EACH ROW EXECUTE FUNCTION daily_cash_single_open_guard();
  `);
  await move(db, SEED, 1000);
  await close(db, SEED);
  return db;
}

const asAdmin = (db: PGlite, on = true) => db.exec(`UPDATE test_ctx SET is_admin = ${on}`);
const idOf = async (db: PGlite, date: string) =>
  (await db.query<{ id: string }>(`SELECT id FROM daily_cash WHERE cash_date='${date}'`)).rows[0].id;
const rowOf = async (db: PGlite, date: string) =>
  (await db.query<any>(`SELECT * FROM daily_cash WHERE cash_date='${date}'`)).rows[0];
const openAs = async (db: PGlite, date: string, adminCaller: boolean) => {
  await asAdmin(db, adminCaller);
  return db.query(`SELECT open_daily_cash($1::date, $2::uuid)`, [date, adminCaller ? worker : null]);
};
const close = async (db: PGlite, date: string, counted: number | null = null) =>
  db.query(`SELECT _close_daily_cash_core($1,$2,NULL,'manual',NULL)`, [await idOf(db, date), counted]);
const reopen = async (db: PGlite, date: string) =>
  db.query(`SELECT _reopen_daily_cash_core($1,'lançamento esquecido',NULL,NULL)`, [await idOf(db, date)]);
const openCount = async (db: PGlite) =>
  Number((await db.query<any>(`SELECT count(*) n FROM daily_cash WHERE status='open'`)).rows[0].n);
const movements = async (db: PGlite) =>
  Number((await db.query<any>(`SELECT count(*) n FROM cash_movements`)).rows[0].n);
const today = async (db: PGlite) =>
  (await db.query<any>(`SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date)::text d`)).rows[0].d as string;

describe("caixas fora da ordem cronológica", { timeout: 60000 }, () => {
  it("administrador abre data antiga nunca aberta sem alterar o dinheiro disponível", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    const dc = await rowOf(db, OLD);
    expect(dc.status).toBe("open");
    expect(Number(dc.opening_balance)).toBe(1000);
    expect(await available(db)).toBe(1000);
    expect(await movements(db)).toBe(1);
  });

  it("trabalhador continua precisando solicitar a abertura de data antiga", async () => {
    const db = await setup();
    await expect(openAs(db, OLD, false)).rejects.toThrow(/solicitação de reabertura/);
    expect(await openCount(db)).toBe(0);
  });

  it("caixa antigo vazio fecha e reabre várias vezes sem divergência", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    for (let i = 1; i <= 3; i++) {
      await close(db, OLD, 1000);
      const dc = await rowOf(db, OLD);
      expect(dc.status).toBe("closed");
      expect(Number(dc.expected_closing_balance)).toBe(1000);
      expect(Number(dc.closing_difference)).toBe(0);
      expect(await available(db)).toBe(1000);
      if (i < 3) await reopen(db, OLD);
    }
    expect(await movements(db)).toBe(1);
    const versions = (await db.query<any>(
      `SELECT version FROM daily_cash_snapshots WHERE cash_date='${OLD}' ORDER BY version`)).rows.map(r => r.version);
    expect(versions).toEqual([1, 2, 3]);
  });

  it("lançamento retroativo em caixa reaberto conta exatamente uma vez", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    await close(db, OLD, 1000);
    await reopen(db, OLD);
    await move(db, OLD, -300);
    expect(await available(db)).toBe(700);
    await close(db, OLD, 700);
    expect(await available(db)).toBe(700);
    // Reabrir e fechar outra data, mais antiga e depois mais nova, não desconta de novo.
    await openAs(db, OLDER, true);
    expect(Number((await rowOf(db, OLDER)).opening_balance)).toBe(700);
    await close(db, OLDER, 700);
    await reopen(db, SEED);
    await close(db, SEED, 700);
    expect(await available(db)).toBe(700);
    expect(await movements(db)).toBe(2);
    // A movimentação mantém a data financeira original.
    const dates = (await db.query<any>(`SELECT cash_date::text d FROM cash_movements ORDER BY amount`)).rows.map(r => r.d);
    expect(dates).toEqual([OLD, SEED]);
  });

  it("estorno retroativo devolve o saldo exatamente uma vez", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    const a = "00000000-0000-0000-0000-0000000000a1", b = "00000000-0000-0000-0000-0000000000b1";
    await move(db, OLD, -300, `,'${a}',NULL,NULL,NULL`);
    await close(db, OLD, 700);
    await reopen(db, OLD);
    await move(db, OLD, 300, `,'${b}',NULL,NULL,'${a}'`);
    await db.exec(`UPDATE cash_movements SET reversed_at = now(), reversal_movement_id = '${b}' WHERE id = '${a}'`);
    expect(await available(db)).toBe(1000);
    await close(db, OLD, 1000);
    await reopen(db, OLD);
    await close(db, OLD, 1000);
    expect(await available(db)).toBe(1000);
  });

  it("só existe um caixa aberto por empresa e trabalhador, em qualquer caminho", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    await expect(openAs(db, OLDER, true)).rejects.toThrow(/Existe um caixa aberto em 10\/12\/2026/);
    await expect(openAs(db, await today(db), false)).rejects.toThrow(/Existe um caixa aberto/);
    await expect(reopen(db, SEED)).rejects.toThrow(/Existe um caixa aberto/);
    await expect(db.exec(`INSERT INTO daily_cash(cash_date,worker_id,admin_id,status,opening_balance)
      VALUES('${OLDER}','${worker}','${admin}','open',0)`)).rejects.toThrow(/Existe um caixa aberto/);
    await expect(db.exec(`UPDATE daily_cash SET status='open' WHERE cash_date='${SEED}'`)).rejects.toThrow(/Existe um caixa aberto/);
    expect(await openCount(db)).toBe(1);
    // Abrir de novo a mesma data devolve o mesmo caixa.
    await openAs(db, OLD, true);
    expect(await openCount(db)).toBe(1);
  });

  it("saldo continua entre datas: o caixa de hoje abre com o disponível atual", async () => {
    const db = await setup();
    await openAs(db, OLD, true);
    await move(db, OLD, 250);
    await close(db, OLD, 1250);
    const t = await today(db);
    await openAs(db, t, false);
    expect(Number((await rowOf(db, t)).opening_balance)).toBe(1250);
    await move(db, t, -50);
    await close(db, t, 1200);
    expect(await available(db)).toBe(1200);
  });

  it("abertura aprovada de data antiga usa o disponível atual, não o apurado de outro dia", async () => {
    const db = await setup();
    // Dia vizinho com valor apurado defasado (caso real: R$ 900 herdados).
    await db.exec(`UPDATE daily_cash SET expected_closing_balance = 900 WHERE cash_date='${SEED}'`);
    const v = (await db.query<any>(`SELECT _historic_opening_balance($1,$2,'2026-12-20') v`, [worker, admin])).rows[0].v;
    expect(Number(v)).toBe(1000);
  });
});
