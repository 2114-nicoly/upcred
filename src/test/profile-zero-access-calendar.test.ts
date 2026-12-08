import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildClientPaymentProfile } from '@/lib/client-payment-profile';

const admin = '10000000-0000-0000-0000-000000000001';
const client = '30000000-0000-0000-0000-000000000001';
const loan = '40000000-0000-0000-0000-000000000009';
const databases: PGlite[] = [];
async function setup(active = true) {
  const db = new PGlite(); databases.push(db);
  await db.exec(readFileSync('src/test/fixtures/profile-zero-source.sql','utf8'));
  for (const file of readdirSync('drizzle/migrations').filter(n=>n.includes('_profile_zero_') && n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`drizzle/migrations/${file}`,'utf8'));
  }
  if (process.env.PROFILE_ZERO_ADDITIONAL_SQL) await db.exec(readFileSync(process.env.PROFILE_ZERO_ADDITIONAL_SQL,'utf8'));
  await db.exec("SET test.user_id='a0000000-0000-0000-0000-000000000001'");
  if (active) await db.query('SELECT activate_client_profile_zero($1,$2)',[admin,'ATIVAR MARCO ZERO']);
  return db;
}
async function context(db: PGlite, id=client): Promise<any> {
  return (await db.query<{ value: any }>('SELECT get_client_profile_zero($1) AS value',[id])).rows[0]?.value;
}
async function create(db: PGlite, successor = false) {
  await db.exec(`INSERT INTO loans(id,client_id,admin_id,worker_id,status,amount,total_amount,remaining_balance,loan_date,renewed_from_loan_id)
    SELECT '${loan}',client_id,admin_id,worker_id,'open',100,120,120,current_date,
      ${successor ? "id" : 'NULL::uuid'} FROM loans WHERE id='40000000-0000-0000-0000-000000000001';
    INSERT INTO installments(id,loan_id,number,amount,due_date)
      VALUES('50000000-0000-0000-0000-000000000008','${loan}',1,60,current_date+1),
      ('50000000-0000-0000-0000-000000000009','${loan}',2,60,current_date+2);`);
}
afterEach(async()=>{ await Promise.all(databases.splice(0).map(db=>db.close())); });
describe('Marco Zero: acesso restrito e calendário automático', {timeout:20000}, ()=>{
  it('sem ativação não captura e retorna null, preservando o funcionamento anterior',async()=>{
    const db=await setup(false); await create(db);
    expect(await context(db)).toBeNull();
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
  });
  it('trabalhador recebe o mesmo contexto do cliente, sem identidades de outro trabalhador',async()=>{
    const db=await setup(); const administrative=await context(db);
    await db.exec("SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000001'");
    expect(await context(db)).toEqual(administrative);
    expect((await context(db)).activation.source_frontier.loan_ids).toEqual([
      '40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000004']);
    expect((await db.query('SELECT * FROM client_profile_zero_activations')).rows).toHaveLength(0);
    await expect(context(db,'30000000-0000-0000-0000-000000000002')).rejects.toMatchObject({code:'42501'});
    await expect(db.query('SELECT activate_client_profile_zero($1,$2)',[admin,'ATIVAR MARCO ZERO'])).rejects.toMatchObject({code:'42501'});
  });
  it.each(['a0000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000003'])('nega outra empresa: %s',async uid=>{
    const db=await setup(); await db.exec(`SET ROLE authenticated; SET test.user_id='${uid}'`);
    await expect(context(db)).rejects.toMatchObject({code:'42501'});
  });
  it('anônimo não executa o leitor',async()=>{
    const db=await setup(); await db.exec('SET ROLE anon');
    await expect(context(db)).rejects.toMatchObject({code:'42501'});
  });
  it('administrador global mantém acesso, trabalhador autorizado recebe também o calendário novo',async()=>{
    const db=await setup(); await create(db); const expected=await context(db);
    await db.exec("SET ROLE authenticated; SET test.user_id='c0000000-0000-0000-0000-000000000001'");
    expect(await context(db)).toEqual(expected);
    await db.exec("SET test.user_id='b0000000-0000-0000-0000-000000000001'");
    expect(await context(db)).toEqual(expected);
    expect((await context(db)).schedules[loan].complete).toBe(true);
  });
  it('transferência preserva contrato acompanhado sem expor identidades ou evidências do trabalhador anterior',async()=>{
    const db=await setup(false);
    await db.exec(`INSERT INTO daily_events(id,loan_id,client_id,admin_id,worker_id)
      SELECT gen_random_uuid(),id,client_id,admin_id,worker_id FROM loans WHERE id='40000000-0000-0000-0000-000000000001'`);
    await db.query('SELECT activate_client_profile_zero($1,$2)',[admin,'ATIVAR MARCO ZERO']);
    await create(db);
    await db.exec(`UPDATE clients SET worker_id='20000000-0000-0000-0000-000000000002' WHERE id='${client}';
      UPDATE loans SET worker_id='20000000-0000-0000-0000-000000000002' WHERE client_id='${client}';
      SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000002'`);
    const z=await context(db);
    expect(z.snapshots).toHaveLength(1);
    expect(z.snapshots[0].worker_id).toBe('20000000-0000-0000-0000-000000000002');
    expect(z.snapshots[0].initial_condition.payment_evidence).toEqual([]);
    expect(z.activation.source_frontier.event_states).toEqual([]);
    expect(z.snapshots[0].initial_condition.financial_base.cash_evidence).toBe('unavailable');
    expect(z.schedules[loan].complete).toBe(true);
  });
  it.each(['novo','renovacao','renegociacao'])('captura %s automaticamente sem abrir perfil e preserva reorganização',async kind=>{
    const db=await setup(); await create(db,kind!=='novo');
    if(kind==='renegociacao') await db.exec(`INSERT INTO loan_renegotiations(id,admin_id,original_loan_id,new_loan_id)
      VALUES(gen_random_uuid(),'${admin}','40000000-0000-0000-0000-000000000001','${loan}')`);
    const rows=(await db.query('SELECT installment_reference FROM client_profile_zero_schedule ORDER BY installment_id')).rows;
    expect(rows).toHaveLength(2);
    await db.exec(`UPDATE installments SET due_date=due_date+10,amount=70,paid_amount=20 WHERE loan_id='${loan}'; UPDATE loans SET status='paid' WHERE id='${loan}'`);
    expect((await db.query('SELECT installment_reference FROM client_profile_zero_schedule ORDER BY installment_id')).rows).toEqual(rows);
    expect((await context(db)).schedules[loan].complete).toBe(true);
    expect((await context(db)).schedules[loan].installments.map((i:any)=>i.amount)).toEqual([60,60]);
  });
  it('não recupera calendários desconhecidos dos contratos anteriores',async()=>{
    const db=await setup(); await db.exec(`INSERT INTO installments(id,loan_id,number,amount,due_date)
      VALUES(gen_random_uuid(),'40000000-0000-0000-0000-000000000004',2,60,current_date+10)`);
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(0);
  });
  it('calendário incompleto permanece desconhecido e completa com inserção posterior',async()=>{
    const db=await setup(); await create(db);
    await db.exec(`INSERT INTO loans(id,client_id,admin_id,worker_id,status) SELECT gen_random_uuid(),client_id,admin_id,worker_id,'open' FROM loans WHERE id='${loan}'`);
    const id=(await db.query<{id:string}>(`SELECT id FROM loans WHERE id NOT IN ('${loan}','40000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000003','40000000-0000-0000-0000-000000000004')`)).rows[0]?.id;
    await db.exec(`INSERT INTO installments(id,loan_id,number,amount,due_date) VALUES(gen_random_uuid(),'${id}',1,60,current_date+1)`);
    expect((await context(db)).schedules[id ?? ''].complete).toBe(false);
    await db.exec(`INSERT INTO installments(id,loan_id,number,amount,due_date) VALUES(gen_random_uuid(),'${id}',2,60,current_date+2)`);
    expect((await context(db)).schedules[id ?? ''].complete).toBe(true);
  });
  it('rollback da criação remove apenas a captura da transação, sem efeitos fora dela',async()=>{
    const db=await setup(); await db.exec('BEGIN'); await create(db); await db.exec('ROLLBACK');
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(0);
    expect((await db.query('SELECT id FROM loans')).rows).toHaveLength(4);
  });
  it('imutabilidade e proibição de inserção direta inclusive service_role',async()=>{
    const db=await setup(); await create(db);
    await expect(db.exec('UPDATE client_profile_zero_schedule SET captured_at=now()')).rejects.toThrow('imutável');
    await db.exec('SET ROLE service_role');
    await expect(db.exec('INSERT INTO client_profile_zero_schedule SELECT * FROM client_profile_zero_schedule LIMIT 1')).rejects.toMatchObject({code:'42501'});
  });
  it('RLS do calendário separa trabalhadores e transferência retira acesso anterior',async()=>{
    const db=await setup(); await create(db);
    await db.exec("SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000002'");
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(0);
    await db.exec("SET test.user_id='b0000000-0000-0000-0000-000000000001'");
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(2);
    await db.exec(`RESET ROLE; UPDATE clients SET worker_id='20000000-0000-0000-0000-000000000002' WHERE id='${client}';
      SET ROLE authenticated; SET test.user_id='b0000000-0000-0000-0000-000000000001'`);
    await expect(context(db)).rejects.toMatchObject({code:'42501'});
    expect((await db.query('SELECT * FROM client_profile_zero_schedule')).rows).toHaveLength(0);
  });
  it('centavos fracionários são conciliados só na análise',async()=>{
    const db=await setup(); await create(db);
    const id='40000000-0000-0000-0000-000000000008';
    await db.exec(`INSERT INTO loans(id,client_id,admin_id,worker_id,status,amount,total_amount,remaining_balance,installment_count)
      SELECT '${id}',client_id,admin_id,worker_id,'open',80,100,100,3 FROM loans WHERE id='${loan}';
      INSERT INTO installments(id,loan_id,number,amount,due_date) SELECT gen_random_uuid(),'${id}',n,100::numeric/3,current_date+n FROM generate_series(1,3) n`);
    const schedule=(await context(db)).schedules[id];
    expect(schedule.complete).toBe(true);
    expect(schedule.installments.map((i:any)=>i.analytical_money.amount)).toEqual([33.33,33.34,33.33]);
    expect((await db.query<{amount:string}>(`SELECT amount FROM installments WHERE loan_id='${id}'`)).rows.every(i=>Number(i.amount)>33.33)).toBe(true);
  });
  it('pontualidade usa calendário congelado e recebimento do dia após reorganização',async()=>{
    const db=await setup(); await create(db);
    // Test dates are authoritative INSERT references, not reconstructed dates.
    const z=await context(db); const day=z.schedules[loan].installments[0].reference_due_date;
    await db.exec(`UPDATE installments SET due_date=due_date+10 WHERE loan_id='${loan}'`);
    const loans=(await db.query<{value:any}>(`SELECT to_jsonb(l) AS value FROM loans l WHERE id='${loan}'`)).rows.map(r=>r.value);
    const profileZero=await context(db);
    profileZero.schedules[loan].installments=profileZero.schedules[loan].installments.map((i:any)=>({...i,amount:i.analytical_money.amount}));
    const data={clientId:client,loans,installments:[],renegotiations:[],profileZero,events:[{
      id:'receipt',loan_id:loan,client_id:client,admin_id:admin,event_type:'pagamento',origin:'rota',cash_date:day,
      amount_in:60,amount_out:0,metadata:{payment_amount:60},created_at:`${day}T12:00:00Z`} ]};
    vi.useFakeTimers();
    const after = new Date(`${day}T12:00:00`); after.setDate(after.getDate()+3); vi.setSystemTime(after);
    const p=buildClientPaymentProfile(data,undefined,{from:day,to:profileZero.schedules[loan].installments[1].reference_due_date});
    vi.useRealTimers();
    expect(p.behavioral?.onTime).toBe(1);
    expect(p.behavioral?.assessments.find(a=>a.dueDate===day)?.state).toBe('cumprida_no_prazo');
  });
});