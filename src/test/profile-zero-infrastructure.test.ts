import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';

// Load deployment SQL itself, never a hand-maintained implementation copy.
const migrationPaths = process.env.PROFILE_ZERO_SQL ? [process.env.PROFILE_ZERO_SQL] : readdirSync('drizzle/migrations')
  .filter(name => name.endsWith('.sql') && name.includes('_profile_zero_')).sort()
  .map(name => `drizzle/migrations/${name}`);
if (migrationPaths.length === 0) throw new Error('Migração do Marco Zero não encontrada');
const migration = migrationPaths.map(path => readFileSync(path, 'utf8')).join('\n');
const source = readFileSync('src/test/fixtures/profile-zero-source.sql', 'utf8');
const admin = '10000000-0000-0000-0000-000000000001';
const loan = '40000000-0000-0000-0000-000000000001';
const installment = '50000000-0000-0000-0000-000000000001';
const event = '60000000-0000-0000-0000-000000000001';
const movement = '70000000-0000-0000-0000-000000000001';
const databases: PGlite[] = [];
async function setup() {
  const db = new PGlite(); databases.push(db);
  await db.exec(source);
  await db.exec(migration);
  await db.exec("SET test.user_id='a0000000-0000-0000-0000-000000000001'");
  return db;
}
async function activate(db: PGlite, company = admin) {
  return (await db.query<{ result: { activation_id: string; contract_count: number; already_active: boolean } }>(
    'SELECT activate_client_profile_zero($1::uuid,$2::text) AS result', [company, 'ATIVAR MARCO ZERO'])).rows[0]?.result;
}
async function baseline(db: PGlite) {
  const row = (await db.query<{ initial_condition: { installments: Array<{ reference_due_date: string; original_due_date: string; confirmed_advance_amount: number | null; advance_evidence: unknown[] }> }; initial_balance: string; evidence_status: string }>(
    'SELECT * FROM client_profile_zero_contracts WHERE loan_id=$1::uuid', [loan])).rows[0];
  if (!row) throw new Error('Fotografia ausente');
  return row;
}
async function receipt(db: PGlite, metadata = true) {
  await db.exec(`
    UPDATE loans SET remaining_balance=100 WHERE id='${loan}';
    UPDATE installments SET paid_amount=20,status='partial' WHERE id='${installment}';
    INSERT INTO cash_movements(id,loan_id,client_id,admin_id,worker_id) SELECT '${movement}',id,client_id,admin_id,worker_id FROM loans WHERE id='${loan}';
    INSERT INTO daily_events(id,loan_id,client_id,admin_id,worker_id,cash_movement_id,metadata)
    SELECT '${event}',id,client_id,admin_id,worker_id,'${movement}',${metadata ? `'{"payment_amount":"20.00","affected_installments":[{"installment_id":"${installment}","amount_applied":"20.00"}]}'::jsonb` : "'{}'::jsonb"} FROM loans WHERE id='${loan}';
  `);
}
afterEach(async () => { await Promise.all(databases.splice(0).map(db => db.close())); });
describe('Marco Zero — migração real em PostgreSQL descartável', { timeout: 20000 }, () => {
  it('instala vazia, sem ativação ou alterações nas fontes', async () => {
    const db = await setup();
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM loans')).rows).toHaveLength(4);
  });
  it('captura exclusivamente open/overdue da empresa e preserva fontes', async () => {
    const db = await setup();
    const before = (await db.query('SELECT to_jsonb(l) AS row FROM loans l ORDER BY id')).rows;
    expect((await activate(db))?.contract_count).toBe(2);
    expect((await db.query('SELECT initial_status FROM client_profile_zero_contracts ORDER BY loan_id')).rows).toEqual([{ initial_status: 'open' }, { initial_status: 'overdue' }]);
    expect((await db.query('SELECT to_jsonb(l) AS row FROM loans l ORDER BY id')).rows).toEqual(before);
  });
  it('idempotência não recaptura pagamentos ou contratos posteriores', async () => {
    const db = await setup(); const first = await activate(db);
    await db.exec(`UPDATE loans SET remaining_balance=1 WHERE id='${loan}'`);
    const second = await activate(db);
    expect(second?.activation_id).toBe(first?.activation_id); expect(second?.already_active).toBe(true);
    expect(Number((await baseline(db)).initial_balance)).toBe(120);
  });
  it('preserva 0,01 sem arredondar ou confundir dinheiro novo', async () => {
    const db = await setup(); await db.exec(`UPDATE loans SET remaining_balance=0.01 WHERE id='${loan}'`);
    await activate(db); const row = await baseline(db);
    expect(Number(row.initial_balance)).toBe(0.01);
    expect(row.initial_condition).toMatchObject({ initial_principal_remaining: null, initial_interest_remaining: null });
  });
  it('erro tardio de centavos desfaz empresa e todas as fotografias', async () => {
    const db = await setup(); await db.exec("UPDATE loans SET amount=100.001 WHERE status='overdue'");
    await expect(activate(db)).rejects.toThrow();
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(0);
  });
  it('não aceita parcelas com frações de centavo', async () => {
    const db = await setup(); await db.exec(`UPDATE installments SET amount=60.001 WHERE loan_id='${loan}'`);
    await expect(activate(db)).rejects.toThrow('precisão de centavos');
  });
  it('usa vencimento vigente e mantém original só informativo', async () => {
    const db = await setup(); await activate(db); const row = await baseline(db);
    const dates = (await db.query<{ due_date: string; original_due_date: string }>('SELECT due_date::text,original_due_date::text FROM installments WHERE id=$1::uuid', [installment])).rows[0];
    expect(row.initial_condition.installments[0]?.reference_due_date).toBe(dates?.due_date);
    expect(row.initial_condition.installments[0]?.original_due_date).toBe(dates?.original_due_date);
    expect(row.initial_condition.installments[0]?.reference_due_date).not.toBe(dates?.original_due_date);
  });
  it('congela pendências anteriores e identifica dia ainda aberto, sem avaliar atraso', async () => {
    const db = await setup(); await db.exec(`UPDATE installments SET due_date=current_date WHERE id='${installment}'`);
    await activate(db); expect((await baseline(db)).initial_condition.installments[0]).toMatchObject({ activation_day_open: true, pre_zero_arrears: false });
  });
  it('confirma antecipação somente com dinheiro e detalhes reconciliados', async () => {
    const db = await setup(); await receipt(db); await activate(db);
    const i = (await baseline(db)).initial_condition.installments[0];
    expect(i?.confirmed_advance_amount).toBe(20); expect(i?.advance_evidence).toHaveLength(1);
  });
  it.each(['undetailed','imported','reversed','penalty','absorbed','discount','inconsistent'])('não inventa antecipação: %s', async kind => {
    const db = await setup(); await receipt(db, kind !== 'undetailed');
    if (kind === 'imported') await db.exec(`UPDATE loans SET is_imported_ongoing=true WHERE id='${loan}'`);
    if (kind === 'reversed') await db.exec(`UPDATE daily_events SET reversed_at=now() WHERE id='${event}'`);
    if (kind === 'penalty') await db.exec(`UPDATE daily_events SET event_type='recebimento_multa' WHERE id='${event}'`);
    if (kind === 'absorbed') await db.exec(`UPDATE loans SET renewed_from_loan_id='40000000-0000-0000-0000-000000000004' WHERE id='${loan}'`);
    if (kind === 'discount') await db.exec(`INSERT INTO loan_renegotiations(id,admin_id,original_loan_id) VALUES(gen_random_uuid(),'${admin}','${loan}')`);
    if (kind === 'inconsistent') await db.exec(`UPDATE installments SET paid_amount=30 WHERE id='${installment}'`);
    await activate(db); expect((await baseline(db)).initial_condition.installments[0]?.confirmed_advance_amount).toBeNull();
    expect((await baseline(db)).evidence_status).toBe('partial');
  });
  it('fronteira usa identidade, inclusive registros posteriores retroativos no mesmo dia', async () => {
    const db = await setup(); await receipt(db); await activate(db);
    await db.exec(`INSERT INTO daily_events(id,loan_id,client_id,admin_id,worker_id,created_at) SELECT '60000000-0000-0000-0000-000000000002',id,client_id,admin_id,worker_id,now()-interval '1 day' FROM loans WHERE id='${loan}'`);
    const row = (await db.query<{ source_frontier: { event_states: Array<{ id: string }> } }>('SELECT source_frontier FROM client_profile_zero_activations')).rows[0];
    expect(row?.source_frontier.event_states.map(e => e.id)).toEqual([event]);
    expect((await db.query('SELECT * FROM daily_events')).rows).toHaveLength(2);
  });
  it.each(['UPDATE client_profile_zero_activations SET financial_date=current_date', 'DELETE FROM client_profile_zero_contracts', 'TRUNCATE client_profile_zero_contracts'])('imutabilidade inclusive proprietário: %s', async sql => {
    const db = await setup(); await activate(db); await expect(db.exec(sql)).rejects.toThrow('imutável');
  });
  it('não permite acrescentar fotografias após commit da ativação', async () => {
    const db = await setup(); await activate(db);
    await expect(db.exec('INSERT INTO client_profile_zero_contracts SELECT * FROM client_profile_zero_contracts LIMIT 1')).rejects.toThrow('fora da transação inicial');
  });
  it.each(['b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000002',''])('nega ativação a trabalhador, outra empresa e anônimo: %s', async user => {
    const db = await setup(); await db.exec(`SET test.user_id='${user}'`);
    await expect(activate(db)).rejects.toMatchObject({ code: '42501' });
  });
  it('exige confirmação explícita e fuso válido', async () => {
    const db = await setup();
    await expect(db.query('SELECT activate_client_profile_zero($1::uuid,$2::text)', [admin,''])).rejects.toMatchObject({ code: '42501' });
    await expect(db.query('SELECT activate_client_profile_zero($1::uuid,$2::text,$3::text)', [admin,'ATIVAR MARCO ZERO','invalid'])).rejects.toThrow('Fuso');
  });
  it('RLS separa trabalhadores, empresa e manifesto administrativo', async () => {
    const db = await setup(); await activate(db);
    await db.exec("SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000001'");
    expect((await db.query('SELECT loan_id FROM client_profile_zero_contracts')).rows).toEqual([{ loan_id: loan }]);
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
    await db.exec("SET test.user_id='a0000000-0000-0000-0000-000000000002'");
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(0);
    await db.exec("SET test.user_id='a0000000-0000-0000-0000-000000000001'");
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(2);
    await db.exec("SET test.user_id='c0000000-0000-0000-0000-000000000001'");
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(2);
  });
  it('transferência não expõe fotografia antiga ao trabalhador anterior', async () => {
    const db = await setup(); await activate(db);
    await db.exec(`UPDATE loans SET worker_id='20000000-0000-0000-0000-000000000002' WHERE id='${loan}'; SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000001'`);
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(0);
  });
  it('sem escrita direta por authenticated/anon/service_role', async () => {
    const db = await setup(); await activate(db);
    await db.exec('SET ROLE authenticated');
    await expect(db.exec('DELETE FROM client_profile_zero_contracts')).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE; SET ROLE anon');
    await expect(db.query('SELECT * FROM client_profile_zero_contracts')).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE; SET ROLE service_role');
    await expect(db.exec(`INSERT INTO client_profile_zero_activations(admin_id,activated_at,financial_date,financial_timezone,activated_by,contract_count,boundary_snapshot,source_frontier)
      VALUES('${admin}',now(),current_date,'America/Sao_Paulo','a0000000-0000-0000-0000-000000000001',0,'','{}')`)).rejects.toMatchObject({ code: '42501' });
  });
  it('escopo inconsistente aborta sem capturar parcialmente', async () => {
    const db = await setup(); await db.exec(`UPDATE loans SET admin_id=NULL WHERE id='${loan}'`);
    await expect(activate(db)).rejects.toThrow('escopo inconsistente');
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
  });
  it('não usa uma visão transacional anterior à barreira', async () => {
    const db = await setup(); await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await expect(activate(db)).rejects.toMatchObject({ code: '25001' }); await db.exec('ROLLBACK');
  });
  it('remove permissões amplas herdadas e não concede escrita autenticada', async () => {
    const db = await setup();
    expect((await db.query("SELECT has_table_privilege('anon','client_profile_zero_contracts','SELECT') AS anon_read, has_table_privilege('authenticated','client_profile_zero_contracts','INSERT') AS auth_write, has_table_privilege('authenticated','client_profile_zero_contracts','SELECT') AS auth_read")).rows)
      .toEqual([{ anon_read: false, auth_write: false, auth_read: true }]);
  });
  it.each(['movement','operation'])('duplicidade por %s cancela tudo, sem duplicar dinheiro', async kind => {
    const db = await setup(); await receipt(db);
    if (kind==='operation') await db.exec(`UPDATE daily_events SET metadata=metadata||'{"operation_id":"same-operation"}'::jsonb`);
    await db.exec(`INSERT INTO daily_events SELECT '60000000-0000-0000-0000-000000000002',loan_id,client_id,admin_id,worker_id,
      ${kind==='movement' ? 'cash_movement_id' : 'NULL::uuid'},cash_date,created_at,event_type,amount_in,amount_out,origin,observation,metadata,reversed_at,reverses_event_id,reversal_event_id FROM daily_events WHERE id='${event}'`);
    await expect(activate(db)).rejects.toThrow('duplicadas');
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM client_profile_zero_contracts')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM cash_movements')).rows).toHaveLength(1);
  });
  it('sem calendário não inventa vencimentos ou completude', async () => {
    const db = await setup(); await db.exec(`DELETE FROM installments WHERE loan_id='${loan}'`); await activate(db);
    expect((await baseline(db)).initial_condition.installments).toEqual([]);
    expect((await baseline(db)).evidence_status).toBe('unavailable');
  });
  it('multas ativas e canceladas são congeladas separadamente, sem criar recebimentos', async () => {
    const db = await setup(); await db.exec(`INSERT INTO penalties(id,loan_id,amount,cancelled_at)
      VALUES(gen_random_uuid(),'${loan}',0.01,NULL),(gen_random_uuid(),'${loan}',5,now())`);
    await activate(db);
    const row = (await db.query<{ condition: { penalties: Array<{ amount: number; cancelled_at: string|null }> } }>(
      'SELECT initial_condition AS condition FROM client_profile_zero_contracts WHERE loan_id=$1::uuid',[loan])).rows[0];
    expect(row?.condition.penalties.filter(p=>p.cancelled_at===null).map(p=>p.amount)).toEqual([0.01]);
    expect(row?.condition.penalties.filter(p=>p.cancelled_at!==null)).toHaveLength(1);
    expect((await db.query('SELECT * FROM daily_events')).rows).toHaveLength(0);
  });
  it('função aceita administrador autenticado sem privilégios diretos de escrita', async () => {
    const db = await setup(); await db.exec('SET ROLE authenticated');
    expect((await activate(db))?.contract_count).toBe(2);
  });
});