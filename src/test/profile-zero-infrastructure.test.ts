import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildClientFinancialProfile } from '@/lib/client-financial-profile';
import { buildClientPaymentProfile } from '@/lib/client-payment-profile';
import { buildClientContractsProfile } from '@/lib/client-contracts-profile';
import type { ClientProfileData } from '@/lib/client-profile-data';
import type { ProfileZeroActivation, ProfileZeroSnapshot } from '@/lib/client-profile-zero';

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
  it('captura frações do contrato apenas na projeção e preserva o valor bruto', async () => {
    const db = await setup(); await db.exec("UPDATE loans SET amount=100.001 WHERE status='overdue'");
    await activate(db);
    const row = (await db.query<{ contractual_amount: string; raw: string }>("SELECT contractual_amount,initial_condition->'loan'->>'amount' AS raw FROM client_profile_zero_contracts WHERE initial_status='overdue'")).rows[0];
    expect(Number(row?.contractual_amount)).toBe(100);
    expect(row?.raw).toBe('100.001');
  });
  it('aceita parcelas fracionárias sem alterar as parcelas reais', async () => {
    const db = await setup(); await db.exec(`UPDATE installments SET amount=60.001 WHERE loan_id='${loan}'`);
    await activate(db);
    expect((await baseline(db)).initial_condition.installments[0]).toMatchObject({ amount: 60.001, analytical_money: { amount: 60, paid_amount: 0, remaining_amount: 60 } });
    expect((await db.query<{ amount: string }>(`SELECT amount FROM installments WHERE loan_id='${loan}'`)).rows[0]?.amount).toBe('60.001');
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
  it('98 parcelas fracionárias somam exatamente o contrato, sem acumular arredondamentos', async () => {
    const db = await setup();
    await db.exec(`DELETE FROM installments WHERE loan_id='${loan}';
      UPDATE loans SET amount=80,total_amount=100,remaining_balance=100,installment_count=98 WHERE id='${loan}';
      INSERT INTO installments(id,loan_id,number,amount,due_date) SELECT gen_random_uuid(),'${loan}',n,100::numeric/98,current_date+n FROM generate_series(1,98) n;`);
    const sources = (await db.query('SELECT to_jsonb(i) AS row FROM installments i ORDER BY id')).rows;
    await activate(db);
    const totals = (await db.query<{ total: string; pending: string; paid: string }>(`SELECT sum((i->'analytical_money'->>'amount')::numeric) AS total,
      sum((i->'analytical_money'->>'remaining_amount')::numeric) AS pending,sum((i->'analytical_money'->>'paid_amount')::numeric) AS paid
      FROM client_profile_zero_contracts c CROSS JOIN LATERAL jsonb_array_elements(c.initial_condition->'installments') i WHERE c.loan_id='${loan}'`)).rows[0];
    expect(Number(totals?.total)).toBe(100); expect(Number(totals?.pending)).toBe(100); expect(Number(totals?.paid)).toBe(0);
    expect((await db.query('SELECT to_jsonb(i) AS row FROM installments i ORDER BY id')).rows).toEqual(sources);
  });
  it('captura real de 98 frações alimenta as três funções sem modificar fontes ou antecipar penalizações', async () => {
    const db = await setup();
    await db.exec(`DELETE FROM installments WHERE loan_id='${loan}';
      UPDATE loans SET amount=80,total_amount=100,remaining_balance=100,installment_count=98 WHERE id='${loan}';
      INSERT INTO installments(id,loan_id,number,amount,due_date) SELECT gen_random_uuid(),'${loan}',n,100::numeric/98,current_date+n FROM generate_series(1,98) n;`);
    const before = (await db.query('SELECT to_jsonb(l) AS row FROM loans l ORDER BY id')).rows;
    await activate(db);
    const activation = (await db.query<{ row: ProfileZeroActivation }>('SELECT to_jsonb(a) AS row FROM client_profile_zero_activations a')).rows[0]?.row;
    const snapshot = (await db.query<{ row: ProfileZeroSnapshot }>(`SELECT to_jsonb(s) AS row FROM client_profile_zero_contracts s WHERE loan_id='${loan}'`)).rows[0]?.row;
    if (!activation || !snapshot) throw new Error('Captura ausente');
    const loans = (await db.query<{ row: any }>(`SELECT to_jsonb(l) AS row FROM loans l WHERE client_id='${snapshot.client_id}'`)).rows.map(r => r.row);
    const data: ClientProfileData = { clientId: snapshot.client_id, loans, events: [], installments: [], renegotiations: [], profileZero: { activation, snapshots: [snapshot] } };
    const financial = buildClientFinancialProfile(data);
    const payment = buildClientPaymentProfile(data);
    const contracts = buildClientContractsProfile(data);
    expect(financial.capitalTotal.value).toBe(80);
    expect(financial.saldoDevedor.value).toBe(100);
    expect(contracts.cycles[0].loanIds).toEqual([loan]);
    expect(payment.dueUntilToday).toBe(0);
    expect(payment.punctuality.value).toBeNull();
    expect(snapshot.initial_condition.installments.reduce((s, i) => s + Math.round(i.analytical_money.amount * 100), 0)).toBe(10000);
    expect((await db.query('SELECT to_jsonb(l) AS row FROM loans l ORDER BY id')).rows).toEqual(before);
  });
  it('quatro contratos fracionários não bloqueiam a captura atômica', async () => {
    const db = await setup();
    await db.exec(`INSERT INTO loans(id,client_id,admin_id,worker_id,status,amount,total_amount,remaining_balance)
      SELECT gen_random_uuid(),client_id,admin_id,worker_id,'open',950,2560.8599999999997,2560.8599999999997 FROM loans CROSS JOIN LATERAL generate_series(1,4) WHERE id='${loan}';`);
    expect((await activate(db))?.contract_count).toBe(6);
    expect((await db.query<{ total: string }>("SELECT contractual_total AS total FROM client_profile_zero_contracts WHERE contractual_amount=950")).rows.map(r=>Number(r.total))).toEqual([2560.86,2560.86,2560.86,2560.86]);
  });
  it('pagamentos parciais conservam centavos entre pago, pendente e total', async () => {
    const db = await setup();
    const row = (await db.query<{ value: { installments: Array<{ analytical_money: { amount: number; paid_amount: number; remaining_amount: number } }> } }>(`SELECT profile_zero_initial_base(
      '{"amount":0.02,"total_amount":0.03,"remaining_balance":0.016,"is_imported_ongoing":true}',
      '[{"id":"a","number":1,"due_date":"2026-12-09","amount":0.014,"paid_amount":0.007,"is_penalty":false,"status":"partial"},
        {"id":"b","number":2,"due_date":"2026-12-10","amount":0.016,"paid_amount":0.007,"is_penalty":false,"status":"partial"}]',false) AS value`)).rows[0];
    const values=row?.value.installments.map(i=>i.analytical_money) ?? [];
    expect(values.reduce((s,i)=>s+Math.round(i.amount*100),0)).toBe(3);
    expect(values.reduce((s,i)=>s+Math.round(i.paid_amount*100),0)).toBe(1);
    expect(values.reduce((s,i)=>s+Math.round(i.remaining_amount*100),0)).toBe(2);
    expect(values.every(i=>Math.round(i.amount*100)===Math.round(i.paid_amount*100)+Math.round(i.remaining_amount*100))).toBe(true);
  });
  it('usa recebimento comprovado e consolidação atual para juros/capital sem reconstrução', async () => {
    const db = await setup(); await receipt(db);
    await db.exec(`INSERT INTO installments(id,loan_id,number,amount,due_date) VALUES(gen_random_uuid(),'${loan}',2,60,current_date+6)`);
    await activate(db);
    expect((await baseline(db)).initial_condition).toMatchObject({
      financial_base: { contractual_principal:100,contracted_interest:20,regular_cash_received:20,interest_received:20,capital_recovered:0,reconciled:true },
      initial_principal_remaining:100,initial_interest_remaining:0,
      behavioral_baseline:{ prior_penalties:0,evaluated_obligations:0,punctuality_percentage:null,evaluate_pre_zero:false }
    });
  });
  it.each(['imported','discount','absorbed','reversed','undetailed'])('não inventa divisão inicial nem recebimento: %s', async kind => {
    const db=await setup(); await receipt(db,kind!=='undetailed');
    await db.exec(`INSERT INTO installments(id,loan_id,number,amount,due_date) VALUES(gen_random_uuid(),'${loan}',2,60,current_date+6)`);
    if(kind==='imported') await db.exec(`UPDATE loans SET is_imported_ongoing=true,amount_already_paid=20 WHERE id='${loan}'`);
    if(kind==='discount') await db.exec(`INSERT INTO loan_renegotiations(id,original_loan_id,admin_id) VALUES(gen_random_uuid(),'${loan}','${admin}')`);
    if(kind==='absorbed') await db.exec(`UPDATE loans SET renewed_from_loan_id='40000000-0000-0000-0000-000000000004' WHERE id='${loan}'`);
    if(kind==='reversed') await db.exec(`UPDATE daily_events SET reversed_at=now() WHERE id='${event}'`);
    await activate(db);
    expect((await baseline(db)).initial_condition).toMatchObject({ financial_base:{ installment_paid_total:20,remaining_balance:100,regular_cash_received:null,interest_received:null,capital_recovered:null } });
  });
  it('divergência financeira é sinalizada sem fabricar reconciliação ou apagar pendência', async () => {
    const db=await setup(); await db.exec(`UPDATE loans SET remaining_balance=50 WHERE id='${loan}'; UPDATE installments SET due_date=current_date-2,paid_amount=10,status='partial' WHERE id='${installment}'`);
    await activate(db);
    expect((await baseline(db)).initial_condition).toMatchObject({ financial_base:{ remaining_balance:50,reconciled:false,regular_cash_received:null },behavioral_baseline:{prior_penalties:0,evaluated_obligations:0} });
    expect((await baseline(db)).initial_condition.installments[0]).toMatchObject({ pre_zero_arrears:true,paid_amount:10,analytical_money:{remaining_amount:50} });
  });
  it('valores inválidos continuam cancelando integralmente a captura', async () => {
    const db=await setup(); await db.exec(`UPDATE installments SET amount=-1 WHERE loan_id='${loan}'`);
    await expect(activate(db)).rejects.toThrow('inválidos');
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
  });
  it('capital recuperado comprovado é separado dos juros e do saldo inicial', async () => {
    const db=await setup(); await receipt(db);
    await db.exec(`UPDATE loans SET remaining_balance=20 WHERE id='${loan}';
      UPDATE installments SET paid_amount=60,status='paid' WHERE id='${installment}';
      INSERT INTO installments(id,loan_id,number,amount,paid_amount,status,due_date) VALUES('50000000-0000-0000-0000-000000000009','${loan}',2,60,40,'partial',current_date+6);
      UPDATE cash_movements SET amount=100 WHERE id='${movement}';
      UPDATE daily_events SET amount_in=100,metadata='{"payment_amount":"100.00","affected_installments":[{"installment_id":"${installment}","amount_applied":"60.00"},{"installment_id":"50000000-0000-0000-0000-000000000009","amount_applied":"40.00"}]}' WHERE id='${event}';`);
    await activate(db);
    expect((await baseline(db)).initial_condition).toMatchObject({ financial_base:{ regular_cash_received:100,interest_received:20,capital_recovered:80,remaining_balance:20 },initial_principal_remaining:20,initial_interest_remaining:0 });
  });
  it('diferença de um centavo entre bases arredondadas é explícita, nunca compensada', async () => {
    const db=await setup();
    const row=(await db.query<{ value: { financial_base: { reconciled: boolean; analytical_pending_difference: number; regular_cash_received: number|null } } }>(`SELECT profile_zero_initial_base(
      '{"amount":0.8,"total_amount":1.004,"remaining_balance":0.506}',
      '[{"id":"a","number":1,"due_date":"2026-12-09","amount":1.004,"paid_amount":0.498,"is_penalty":false,"status":"partial"}]',true) AS value`)).rows[0];
    expect(row?.value.financial_base).toMatchObject({ reconciled:false,analytical_pending_difference:-0.01,regular_cash_received:null });
  });
  it.each([
    [4000,'13852.8','12698.4000000000001','13852.7999999999988','1154.3999999999999',false,true],
    [950,'2560.8599999999997','2560.8599999999997','2560.85999999999970','0',false,true],
    [950,'2560.8599999999997','2134.0499999999997','2134.04999999999975','0',true,false],
    [403.6,'524.6800000000001','524.6800000000001','524.6800000000001','0',false,true],
  ])('consolidação real fracionária preserva base %s / %s sem reconstituir história', async (amount,total,balance,scheduled,paid,imported,reconciled) => {
    const db=await setup();
    const row=(await db.query<{ value: { financial_base: { reconciled: boolean; regular_cash_received: number|null }; installments: unknown[] } }>(`SELECT profile_zero_initial_base($1::jsonb,$2::jsonb,false) AS value`,[
      `{"amount":${amount},"total_amount":${total},"remaining_balance":${balance},"is_imported_ongoing":${imported}}`,
      `[{"id":"a","number":1,"due_date":"2026-12-09","amount":${scheduled},"paid_amount":${paid},"is_penalty":false,"status":"partial"}]`
    ])).rows[0];
    expect(row?.value.financial_base.reconciled).toBe(reconciled);
    expect(row?.value.financial_base.regular_cash_received).toBeNull();
    expect(row?.value.installments).toHaveLength(1);
  });
});