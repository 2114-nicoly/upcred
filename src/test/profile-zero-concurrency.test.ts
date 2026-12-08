import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';

// Optional disposable real PostgreSQL only; never inherits the managed database connection.
const socket = process.env.PROFILE_ZERO_PG_SOCKET;
let database = 'postgres';
const run = promisify(execFile);
async function sql(query: string) {
  if (!socket?.startsWith('/tmp/profile-zero/')) throw new Error('Somente cluster descartável do Marco Zero');
  const { stdout } = await run('psql', ['-X','-qAt','-v','ON_ERROR_STOP=1','-h',socket,'-p','55439','-U','nobody','-d',database,'-c',query],
    { timeout: 30000, env: { PATH: process.env.PATH, PGAPPNAME: 'profile-zero-disposable-test' } });
  return stdout.trim();
}
async function waitFor(query: string) {
  for (let i=0;i<100;i++) {
    if (await sql(query)==='t') return;
    await new Promise(resolve => setTimeout(resolve,20));
  }
  throw new Error('Sessão concorrente não atingiu o ponto esperado');
}
describe.skipIf(!socket)('Marco Zero — sessões PostgreSQL independentes', () => {
  afterAll(async () => {
    if (database==='postgres') return;
    const disposable=database; database='postgres';
    await sql(`DROP DATABASE ${disposable}`);
  });
  it('barreira aguarda escrita anterior, serializa ativações e distingue escrita posterior retroativa', async () => {
    const dataDirectory = await sql("SELECT current_setting('data_directory')");
    expect(dataDirectory.startsWith('/tmp/profile-zero/')).toBe(true);
    const paths = process.env.PROFILE_ZERO_SQL ? [process.env.PROFILE_ZERO_SQL] : readdirSync('drizzle/migrations')
      .filter(name=>name.endsWith('.sql') && name.includes('_profile_zero_')).sort().map(name=>`drizzle/migrations/${name}`);
    if (paths.length===0) throw new Error('Migração não encontrada');
    const disposable=`profile_zero_${process.pid}`;
    await sql(`CREATE DATABASE ${disposable}`); database=disposable;
    await sql(readFileSync('src/test/fixtures/profile-zero-source.sql','utf8'));
    for (const path of paths) await sql(readFileSync(path,'utf8'));
    const admin = '10000000-0000-0000-0000-000000000001';
    const loan = '40000000-0000-0000-0000-000000000001';
    const login = "SET test.user_id='a0000000-0000-0000-0000-000000000001';";
    const call = `SELECT activate_client_profile_zero('${admin}','ATIVAR MARCO ZERO')`;
    const prior = sql(`BEGIN; UPDATE loans SET remaining_balance=99.99 WHERE id='${loan}'; SELECT pg_sleep(2); COMMIT;`);
    await waitFor("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%remaining_balance=99.99%' AND wait_event='PgSleep')");
    const activation = sql(`${login} BEGIN; ${call}; SELECT pg_sleep(2); COMMIT;`);
    // The first activation must be waiting for the pre-existing writer, not returning early.
    await waitFor("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%ATIVAR MARCO ZERO%' AND wait_event_type='Lock')");
    const duplicate = sql(`${login} ${call};`);
    await prior;
    await waitFor("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%ATIVAR MARCO ZERO%' AND wait_event='PgSleep')");
    const later = sql(`INSERT INTO daily_events(id,loan_id,client_id,admin_id,worker_id,created_at,cash_date)
      SELECT '60000000-0000-0000-0000-000000000009',id,client_id,admin_id,worker_id,now()-interval '1 day',current_date FROM loans WHERE id='${loan}'`);
    await waitFor("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%60000000-0000-0000-0000-000000000009%' AND wait_event_type='Lock')");
    const [first,second] = await Promise.all([activation,duplicate]); await later;
    expect(JSON.parse(first).already_active).toBe(false);
    expect(JSON.parse(second).already_active).toBe(true);
    expect(JSON.parse(first).activation_id).toBe(JSON.parse(second).activation_id);
    expect(await sql(`SELECT initial_balance FROM client_profile_zero_contracts WHERE loan_id='${loan}'`)).toBe('99.99');
    expect(await sql('SELECT count(*) FROM client_profile_zero_activations')).toBe('1');
    expect(await sql('SELECT count(*) FROM client_profile_zero_contracts')).toBe('2');
    expect(await sql("SELECT source_frontier->'event_states' FROM client_profile_zero_activations")).toBe('[]');
    expect(await sql('SELECT count(*) FROM daily_events')).toBe('1');
  },30000);
  it('captura automática é transacional e mantém a referência diante de reorganização concorrente', async () => {
    const loan='40000000-0000-0000-0000-000000000008';
    const installment='50000000-0000-0000-0000-000000000008';
    await sql(`INSERT INTO loans(id,client_id,admin_id,worker_id,status,installment_count)
      SELECT '${loan}',client_id,admin_id,worker_id,'open',1 FROM loans WHERE id='40000000-0000-0000-0000-000000000001'`);
    const inserting=sql(`BEGIN; INSERT INTO installments(id,loan_id,number,amount,due_date)
      VALUES('${installment}','${loan}',1,120,current_date+1); SELECT pg_sleep(1); COMMIT;`);
    await waitFor(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%${installment}%' AND wait_event='PgSleep')`);
    expect(await sql(`SELECT count(*) FROM client_profile_zero_schedule WHERE installment_id='${installment}'`)).toBe('0');
    await inserting;
    const original=await sql(`SELECT installment_reference->>'reference_due_date' FROM client_profile_zero_schedule WHERE installment_id='${installment}'`);
    const first=sql(`BEGIN; UPDATE installments SET due_date=due_date+10 WHERE id='${installment}'; SELECT pg_sleep(1); COMMIT;`);
    await waitFor(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%due_date+10%' AND wait_event='PgSleep')`);
    const second=sql(`UPDATE installments SET due_date=due_date+5 WHERE id='${installment}'`);
    await waitFor(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND query LIKE '%due_date+5%' AND wait_event_type='Lock')`);
    await Promise.all([first,second]);
    expect(await sql(`SELECT installment_reference->>'reference_due_date' FROM client_profile_zero_schedule WHERE installment_id='${installment}'`)).toBe(original);
    expect(await sql(`SELECT due_date=(current_date+16) FROM installments WHERE id='${installment}'`)).toBe('t');
    expect(await sql(`SELECT count(*) FROM client_profile_zero_schedule WHERE installment_id='${installment}'`)).toBe('1');
  },30000);
});