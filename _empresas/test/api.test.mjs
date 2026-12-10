import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handle, sha256Hex } from '../src/api.mjs';

class LocalD1 {
  constructor() { this.sql = new DatabaseSync(':memory:'); this.sql.exec(readFileSync(new URL('../migrations/0001.sql', import.meta.url), 'utf8')); }
  prepare(q) { const db = this; let v = []; const conv = (x) => x instanceof Uint8Array ? Buffer.from(x) : x;
    return { bind(...a) { v = a.map(conv); return this; }, async first() { return db.sql.prepare(q).get(...v) || null; }, async all() { return { results: db.sql.prepare(q).all(...v) }; }, async run() { const r = db.sql.prepare(q).run(...v); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; }, _q: q, _v: () => v }; }
  async batch(st) { this.sql.exec('BEGIN'); try { const o = st.map((s) => this.sql.prepare(s._q).run(...s._v())); this.sql.exec('COMMIT'); return o; } catch (e) { this.sql.exec('ROLLBACK'); throw e; } }
}
const ORIGIN = 'https://humagencia.test';
const DIR = [{ id: 'E-00001', name: 'Comercio Uno', locality: 'La Plata', lat: -34.92, lng: -57.95 }, { id: 'E-00002', name: 'Comercio Dos', locality: 'Berisso', lat: -34.87, lng: -57.88 }];
const CLAVE = 'k'.repeat(48);

async function sistema({ cifrado = true } = {}) {
  const db = new LocalD1();
  const mails = [];
  const env = { EMPRESAS_DB: db, ...(cifrado ? { CV_KEY: 'c'.repeat(40) } : {}), ASSETS: { fetch: async () => Response.json(DIR) } };
  await db.prepare('INSERT INTO emp_config(clave,valor) VALUES(?,?)').bind('admin_hash', await sha256Hex('admin:' + CLAVE)).run();
  for (const [codigo, fila, lat] of [['P-AAAAAA', 1, -34.921], ['P-BBBBBB', 2, -34.80]]) {
    await db.prepare("INSERT INTO emp_candidatos(codigo,tarea,oficio,zona,localidad,lat,lng,autorizacion,autorizacion_fecha,autorizacion_texto,ref_envio,ref_fila,cargado,actualizado) VALUES(?,?,?,?,?,?,?,'vigente','2026-11-20','t',?,?,'x','x')")
      .bind(codigo, 'Atención al público', 'Ventas', 'Centro', 'La Plata', lat, -57.95, 'env-' + fila, fila).run();
  }
  const jars = {};
  async function pedir(quien, path, { body, method, raw, origin = ORIGIN } = {}) {
    const jar = jars[quien] ||= new Map();
    const headers = new Headers({ Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '), 'CF-Connecting-IP': quien });
    if (method === 'POST' || body !== undefined || raw) headers.set('Origin', origin);
    const res = await handle(new Request(ORIGIN + '/piloto/api/' + path, { method: method || (body !== undefined || raw ? 'POST' : 'GET'), headers, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) }), env);
    for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar.set(k, v); else jar.delete(k); }
    const tipo = res.headers.get('Content-Type') || '';
    return { status: res.status, headers: res.headers, data: tipo.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  }
  return { db, env, mails, pedir };
}
async function preparar(s, { precio = 1000 } = {}) {
  assert.equal((await s.pedir('fede', 'admin/ingresar', { body: { clave: CLAVE } })).status, 200);
  await s.pedir('fede', 'admin/config', { body: { precio, titular: 'Federico Prueba', alias: 'humagencia.prueba' } });
  const a = await s.pedir('fede', 'admin/accesos', { body: { comercio: 'E-00001' } });
  const cv = new TextEncoder().encode('%PDF-1.4 CV de prueba');
  assert.equal((await s.pedir('fede', 'admin/candidatos/P-AAAAAA/cv?ext=pdf', { raw: cv })).status, 200);
  return { codigo: a.data.codigo, cv };
}

function ordenIndividualAnterior(s){
  const id='ORD-AAAAAAAA';
  s.db.sql.prepare("INSERT INTO emp_ordenes(id,acceso_id,comercio_id,candidato,precio,estado,creada,actualizada) SELECT ?,id,comercio_id,'P-AAAAAA',1000,'pendiente','ayer','ayer' FROM emp_accesos WHERE comercio_id='E-00001'").run(id);
  return id;
}

test('recorrido completo: tarjetas mínimas, orden única, acreditación manual y descarga solo de ese CV', async () => {
  const s = await sistema();
  const { codigo, cv } = await preparar(s);
  assert.equal((await s.pedir('emp', 'empresa/tarjetas')).status, 401);
  assert.equal((await s.pedir('emp', 'empresa/ingresar', { body: { codigo, comercio: 'E-00002' } })).status, 401, 'código de otro comercio');
  assert.equal((await s.pedir('emp', 'empresa/ingresar', { body: { codigo, comercio: 'E-00001' } })).status, 200);
  const t = await s.pedir('emp', 'empresa/tarjetas?radio=3');
  assert.deepEqual(t.data.tarjetas.map((x) => x.perfil), ['P-AAAAAA'], 'el perfil a 13 km queda fuera del radio');
  assert.deepEqual(Object.keys(t.data.tarjetas[0]).sort(), ['disponible', 'distancia', 'miEstado', 'oficio', 'perfil', 'tarea', 'zona']);
  const d = await s.pedir('emp', 'empresa/tarjetas/P-AAAAAA');
  assert.equal(d.data.precio, 1000); assert.equal(d.data.compraDisponible, false);
  assert.equal((await s.pedir('emp', 'empresa/tarjetas/P-BBBBBB/orden', { body: {} })).status, 409, 'sin CV cargado no se cobra');
  assert.equal((await s.pedir('emp','empresa/tarjetas/P-AAAAAA/orden',{body:{}})).status,409);
  assert.equal((await s.pedir('emp', 'empresa/cv/P-AAAAAA')).status, 403, 'orden pendiente no abre el CV');
  const id = ordenIndividualAnterior(s);
  assert.equal((await s.pedir('emp', `admin/ordenes/${id}/acreditar`, { body: { confirmo: 'ACREDITADA' } })).status, 401, 'la empresa no puede acreditar');
  assert.equal((await s.pedir('fede', `admin/ordenes/${id}/acreditar`, { body: {} })).status, 400, 'requiere confirmación explícita');
  const ac = await s.pedir('fede', `admin/ordenes/${id}/acreditar`, { body: { confirmo: 'ACREDITADA', nota: 'visto en banco' } });
  assert.equal(ac.data.estado, 'acreditada');
  const desc = await s.pedir('emp', 'empresa/cv/P-AAAAAA');
  assert.equal(desc.status, 200); assert.deepEqual([...desc.data], [...cv]);
  assert.match(desc.headers.get('Cache-Control'), /no-store/);
  assert.equal((await s.pedir('emp', 'empresa/cv/P-BBBBBB')).status, 403, 'no abre otros perfiles');
  const res = await s.pedir('fede', 'admin/resumen');
  assert.ok(res.data.avisos.some((a) => a.tipo === 'orden_acreditada' && a.texto.includes(id) && a.texto.includes('Comercio Uno') && !a.texto.includes('PDF')));
});

test('otro comercio no hereda el acceso; revocar la autorización corta la descarga', async () => {
  const s = await sistema();
  const { codigo } = await preparar(s);
  const otro = (await s.pedir('fede', 'admin/accesos', { body: { comercio: 'E-00002' } })).data.codigo;
  await s.pedir('emp', 'empresa/ingresar', { body: { codigo, comercio: 'E-00001' } });
  await s.pedir('emp2', 'empresa/ingresar', { body: { codigo: otro, comercio: 'E-00002' } });
  const id = ordenIndividualAnterior(s);
  await s.pedir('fede', `admin/ordenes/${id}/acreditar`, { body: { confirmo: 'ACREDITADA' } });
  assert.equal((await s.pedir('emp2', 'empresa/cv/P-AAAAAA')).status, 403);
  await s.pedir('fede', 'admin/candidatos/P-AAAAAA/revocar', { body: {} });
  assert.equal((await s.pedir('emp', 'empresa/cv/P-AAAAAA')).status, 403);
});

test('sin precio, sin clave de cifrado o con autorización revocada antes de acreditar no hay cobro ni acceso', async () => {
  const s = await sistema();
  const { codigo } = await preparar(s, { precio: null });
  await s.pedir('emp', 'empresa/ingresar', { body: { codigo, comercio: 'E-00001' } });
  assert.equal((await s.pedir('emp', 'empresa/tarjetas/P-AAAAAA/orden', { body: {} })).data.error, 'USAR_PAQUETE');
  await s.pedir('fede', 'admin/config', { body: { precio: 1500 } });
  const id = ordenIndividualAnterior(s);
  await s.db.prepare("UPDATE emp_candidatos SET autorizacion='revocada' WHERE codigo='P-AAAAAA'").run();
  const ac = await s.pedir('fede', `admin/ordenes/${id}/acreditar`, { body: { confirmo: 'ACREDITADA' } });
  assert.equal(ac.data.estado, 'no_habilitable');
  assert.equal((await s.pedir('emp', 'empresa/cv/P-AAAAAA')).status, 403);
  const s2 = await sistema({ cifrado: false });
  await s2.pedir('fede', 'admin/ingresar', { body: { clave: CLAVE } });
  assert.equal((await s2.pedir('fede', 'admin/candidatos/P-AAAAAA/cv?ext=pdf', { raw: new Uint8Array([1]) })).data.error, 'CIFRADO_NO_CONFIGURADO');
});

test('el CV queda cifrado en la base y no hay rutas públicas de datos', async () => {
  const s = await sistema();
  await preparar(s);
  const row = s.db.sql.prepare('SELECT datos FROM emp_cv').get();
  assert.ok(!Buffer.from(row.datos).toString('latin1').includes('CV de prueba'));
  assert.equal((await s.pedir('anon', 'admin/resumen')).status, 401);
  assert.equal((await s.pedir('anon', 'admin/ingresar', { body: { clave: 'x'.repeat(48) } })).status, 401);
  assert.equal((await s.pedir('anon', 'empresa/ingresar', { body: { codigo: 'AAAA-AAAA-AAAA', comercio: 'E-00001' }, origin: 'https://otro.example' })).status, 403);
  const e = await s.pedir('anon', 'estado');
  assert.deepEqual(Object.keys(e.data).sort(), ['compraConfigurada', 'empresas']);
});

test('paquete: total fijo, sesión, selección, conciliación bancaria y entrega aislada',async()=>{
  const s=await sistema();
  const {codigo}=await preparar(s);
  const req=(who,path,b)=>s.pedir(who,path,{body:b});
  await req('e','empresa/ingresar',{codigo,comercio:'E-00001'});
  const path='empresa/paquetes';
  const b={medio:'transferencia',perfiles:['P-AAAAAA'],precio:1};
  assert.equal((await req('anon',path,b)).status,401);
  assert.equal((await req('e',path,b)).status,503);
  for(const migration of ['0002_paquetes.sql','0003_devoluciones.sql'])s.db.sql.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  s.env.PAQUETES_ACTIVOS='1';
  const {AUTORIZACION_TEXTO}=await import('../src/api.mjs');
  s.db.sql.prepare('UPDATE emp_candidatos SET autorizacion_texto=?').run(AUTORIZACION_TEXTO);
  assert.equal((await req('e',path,b)).status,409);
  s.env.TRANSFERENCIA_DESTINO_VERIFICADO=JSON.stringify({titular:'Federico Prueba',alias:'humagencia.prueba',cbu:''});
  assert.equal((await req('e',path,{...b,perfiles:Array(4).fill('P-AAAAAA')})).status,400);
  const o=(await req('e',path,b)).data;
  assert.equal(o.importe,10000);
  assert.equal((await req('e',path,b)).data.id,o.id);
  assert.equal((await req('e',path+'/'+o.id,{comprobante:true})).status,409);
  const admin='admin/paquetes/'+o.id;
  const banco={confirmo:'ACREDITADA_EN_BANCO',importe:10000,moneda:'ARS',comercio:'E-00001',referencia:'MOV-TEST-0001'};
  assert.equal((await req('e',admin,banco)).status,401);
  assert.equal((await req('fede',admin,{...banco,importe:1})).status,409);
  assert.equal((await req('fede',admin,banco)).data.estado,'acreditada');
  s.env.PAQUETES_ACTIVOS='0';
  assert.equal((await s.pedir('e','empresa/cv/P-AAAAAA')).status,200);
  assert.equal((await s.pedir('e','empresa/cv/P-BBBBBB')).status,403);
  await req('fede','admin/candidatos/P-AAAAAA/revocar',{});
  assert.equal((await s.pedir('e','empresa/cv/P-AAAAAA')).status,403);
  assert.equal(s.db.sql.prepare("SELECT count(*) AS n FROM emp_avisos WHERE tipo='paquete_acreditado'").get().n,1);
});

test('Mercado Pago: requiere acreditación real íntegra en la cuenta y orden correctas',async()=>{
  const {verificaPago}=await import('../src/paquetes.mjs');
  const orden={id:'orden',comercio:'E-00001',destino:'123'};
  const pago={status:'approved',status_detail:'accredited',live_mode:true,collector_id:123,external_reference:'orden',metadata:{comercio:'E-00001'},currency_id:'ARS',transaction_amount:10000,transaction_amount_refunded:0};
  assert.equal(verificaPago(pago,orden),true);
  for(const cambio of [{status:'pending'},{status_detail:'pending'},{live_mode:false},{collector_id:456},{external_reference:'otra'},{metadata:{}},{currency_id:'USD'},{transaction_amount:1},{transaction_amount_refunded:10000}]){
    assert.equal(verificaPago({...pago,...cambio},orden),false);
  }
});

test('checkout MP: dos CV elegidos, total fijo, reconsulta al proveedor y entrega solo al comercio pagador',async(t)=>{
  const s=await sistema();
  const {codigo,cv}=await preparar(s);
  const post=(who,path,b)=>s.pedir(who,path,{body:b});
  const otro=(await post('fede','admin/accesos',{comercio:'E-00002'})).data.codigo;
  await post('e','empresa/ingresar',{codigo,comercio:'E-00001'});
  await post('otro','empresa/ingresar',{codigo:otro,comercio:'E-00002'});
  await s.pedir('fede','admin/candidatos/P-BBBBBB/cv?ext=pdf',{raw:cv});
  for(const migration of ['0002_paquetes.sql','0003_devoluciones.sql'])s.db.sql.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  const {AUTORIZACION_TEXTO}=await import('../src/api.mjs');
  s.db.sql.prepare('UPDATE emp_candidatos SET autorizacion_texto=?').run(AUTORIZACION_TEXTO);
  Object.assign(s.env,{PAQUETES_ACTIVOS:'1',MP_ACCESS_TOKEN:'prueba-local',MP_WEBHOOK_SECRET:'solo-prueba',MP_COLLECTOR_ID:'91'});
  let preference,acreditado=false;
  t.mock.method(globalThis,'fetch',async(url,opt)=>{
    const path=new URL(url).pathname;
    if(path==='/users/me')return Response.json({id:91});
    if(path==='/checkout/preferences'){
      preference=JSON.parse(opt.body);
      return Response.json({collector_id:91,init_point:'https://www.mercadopago.com.ar/checkout/test'});
    }
    if(path==='/v1/payments/search')return Response.json({results:[{id:12345}]});
    assert.equal(path,'/v1/payments/12345');
    return Response.json({id:12345,status:acreditado?'approved':'pending',status_detail:'accredited',live_mode:true,
      metadata:preference.metadata,collector_id:91,external_reference:preference.external_reference,currency_id:'ARS',
      transaction_amount:10000,transaction_amount_refunded:0});
  });
  const o=(await post('e','empresa/paquetes',{medio:'mercadopago',perfiles:['P-AAAAAA','P-BBBBBB']})).data;
  assert.equal(preference.items[0].unit_price,10000);assert.equal(preference.items[0].quantity,1);
  const path='empresa/paquetes/'+o.id;
  assert.equal((await post('e',path,{status:'approved'})).status,409);
  assert.equal((await post('otro',path,{})).status,404);
  acreditado=true;
  assert.equal((await post('e',path,{})).data.estado,'acreditada');
  for(const id of ['P-AAAAAA','P-BBBBBB']){
    assert.equal((await s.pedir('e','empresa/cv/'+id)).status,200);
    assert.equal((await s.pedir('otro','empresa/cv/'+id)).status,403);
  }
});

test('webhook firmado sin sesión: reconsulta, acredita una vez y permite reintento tras error del proveedor',async(t)=>{
  const s=await sistema();
  const {codigo}=await preparar(s);
  await s.pedir('e','empresa/ingresar',{body:{codigo,comercio:'E-00001'}});
  for(const migration of ['0002_paquetes.sql','0003_devoluciones.sql'])s.db.sql.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  const {AUTORIZACION_TEXTO}=await import('../src/api.mjs');
  s.db.sql.prepare('UPDATE emp_candidatos SET autorizacion_texto=?').run(AUTORIZACION_TEXTO);
  const id=crypto.randomUUID();
  s.db.sql.prepare('INSERT INTO emp_paquetes(id,comercio,perfiles,medio,destino) VALUES(?,?,?,?,?)')
    .run(id,'E-00001','["P-AAAAAA"]','mercadopago','123');
  Object.assign(s.env,{PAQUETES_ACTIVOS:'1',MP_ACCESS_TOKEN:'simulado',MP_WEBHOOK_SECRET:'solo-prueba',MP_COLLECTOR_ID:'123'});
  const pago={id:55,status:'approved',status_detail:'accredited',external_reference:id,metadata:{comercio:'E-00001'},
    currency_id:'ARS',transaction_amount:10000,transaction_amount_refunded:0,live_mode:true,collector_id:123};
  let consultas=0, falla=false;
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://api.mercadopago.com/v1/payments/'+pago.id);consultas++;
    return falla?new Response(null,{status:503}):Response.json(pago);
  });
  const {createHmac}=await import('node:crypto');
  async function aviso({secret='solo-prueba',ts=Math.floor(Date.now()/1000),pid=String(pago.id)}={}){
    const v1=createHmac('sha256',secret).update('id:'+pid+';request-id:req-1;ts:'+ts+';').digest('hex');
    return handle(new Request(ORIGIN+'/piloto/api/pagos/mercadopago/webhook?data.id='+pid+'&type=payment',{
      method:'POST',headers:{'x-request-id':'req-1','x-signature':'ts='+ts+',v1='+v1},body:'{"status":"approved"}'}),s.env);
  }
  assert.equal((await aviso({secret:'incorrecta'})).status,401);
  assert.equal((await aviso({ts:1000000000})).status,401);assert.equal(consultas,0);
  falla=true;assert.equal((await aviso()).status,503);falla=false;
  pago.transaction_amount=5;assert.equal((await aviso()).status,200);
  assert.equal((await s.pedir('e','empresa/cv/P-AAAAAA')).status,403);
  pago.transaction_amount=10000;
  assert.equal((await aviso()).status,200);assert.equal((await aviso()).status,200);
  s.env.PAQUETES_ACTIVOS='0';
  assert.equal((await s.pedir('e','empresa/cv/P-AAAAAA')).status,200);
  assert.equal((await s.pedir('e','empresa/cv/P-BBBBBB')).status,403);
  const segunda=crypto.randomUUID();
  s.db.sql.prepare('INSERT INTO emp_paquetes(id,comercio,perfiles,medio,destino) VALUES(?,?,?,?,?)').run(segunda,'E-00001','["P-BBBBBB"]','mercadopago','123');
  pago.external_reference=segunda;pago.id=56;
  // Otra notificación usa una referencia diferente para el segundo cobro.
  await s.db.prepare("UPDATE emp_candidatos SET autorizacion='revocada' WHERE codigo='P-BBBBBB'").run();
  assert.equal((await aviso()).status,200);assert.equal((await aviso()).status,200);
  assert.equal(s.db.sql.prepare('SELECT referencia FROM emp_paquetes_devoluciones WHERE orden=?').get(segunda).referencia,'56');
  assert.equal(s.db.sql.prepare("SELECT count(*) AS n FROM emp_avisos WHERE tipo='paquete_devolucion'").get().n,1);
  assert.equal((await s.pedir('e','empresa/cv/P-BBBBBB')).status,403);
  assert.equal(s.db.sql.prepare("SELECT count(*) AS n FROM emp_avisos WHERE tipo='paquete_acreditado'").get().n,1);
});
