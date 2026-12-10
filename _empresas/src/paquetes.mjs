const TOTAL = 10000;
const mp = 'https://api.mercadopago.com';
const reply = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
const fail = (error,status=409) => reply({error},status);
export function verificaPago(p,orden) {
  return p.status === 'approved' && p.status_detail === 'accredited' && p.live_mode === true &&
    p.external_reference === orden.id && String(p.collector_id) === orden.destino &&
    p.metadata?.comercio === orden.comercio && p.currency_id === 'ARS' &&
    p.transaction_amount === TOTAL && p.transaction_amount_refunded === 0;
}
async function proveedor(env,path,options={}) {
  const r=await fetch(mp+path,{...options,redirect:'error',headers:{Authorization:'Bearer '+env.MP_ACCESS_TOKEN,'Content-Type':'application/json',...options.headers}});
  if (!r.ok) throw Error('Proveedor no disponible');
  return r.json();
}
export async function paquetes({req,env,db,path,comercio,body,cvDisponible,transferencia}) {

  const admin=path.startsWith('admin/');
  const base=admin?'admin/paquetes':'empresa/paquetes';
  if(!admin && path===base && req.method==='POST' && env.PAQUETES_ACTIVOS!=='1')return fail('VENTA_CERRADA',503);
  if(!await esquemaPaquetes(db))return req.method==='GET'?reply({ordenes:[]}):fail('VENTA_CERRADA',503);
  if(path===base && req.method==='GET'){
    const query=admin?'SELECT p.*,d.orden AS devolucion FROM emp_paquetes p LEFT JOIN emp_paquetes_devoluciones d ON p.id=d.orden ORDER BY p.creado DESC LIMIT 100':'SELECT p.*,d.orden AS devolucion FROM emp_paquetes p LEFT JOIN emp_paquetes_devoluciones d ON p.id=d.orden WHERE comercio=? ORDER BY p.creado DESC LIMIT 100';
    const st=db.prepare(query);
    const {results}=await (admin?st:st.bind(comercio)).all();
    return reply({ordenes:results.map(o=>({id:o.id,comercio:o.comercio,perfiles:JSON.parse(o.perfiles),estado:o.devolucion?"devolución pendiente":o.estado,medio:o.medio,precio:o.precio}))});
  }
  if(req.method!=='POST') return fail('METODO',405);
  const b=await body();
  if(!admin && path===base){
    const ids=b.perfiles;
    if(!Array.isArray(ids)||ids.length<1||ids.length>3||new Set(ids).size!==ids.length||
      ids.some(x=>typeof x!=='string'||!/^P-[A-Z0-9]{6}$/.test(x))) return fail('SELECCION_INVALIDA',400);
    const perfiles=JSON.stringify([...ids].sort());
    for(const id of ids) if(!await cvDisponible(id))return fail('CV_NO_DISPONIBLE');
    let destino;
    if(b.medio==='mercadopago' && env.MP_WEBHOOK_SECRET && env.MP_ACCESS_TOKEN && /^\d+$/.test(env.MP_COLLECTOR_ID||'')){
      const user=await proveedor(env,'/users/me');
      if(String(user.id)!==env.MP_COLLECTOR_ID) return fail('DESTINO_NO_VALIDADO');
      destino=env.MP_COLLECTOR_ID;
    } else if(b.medio==='transferencia' && transferencia && env.TRANSFERENCIA_DESTINO_VERIFICADO===JSON.stringify(transferencia)){
      destino=JSON.stringify(transferencia);
    } else return fail('DESTINO_NO_VALIDADO');
    await db.prepare('INSERT INTO emp_paquetes(id,comercio,perfiles,medio,destino) VALUES(?,?,?,?,?) ON CONFLICT(comercio,perfiles) DO NOTHING')
      .bind(crypto.randomUUID(),comercio,perfiles,b.medio,destino).run();
    const o=await db.prepare('SELECT * FROM emp_paquetes WHERE comercio=? AND perfiles=?').bind(comercio,perfiles).first();
    if(o.referencia||o.medio!==b.medio||o.destino!==destino||o.estado!=='pendiente') return fail('REVISAR_ORDEN_EXISTENTE');
    if(b.medio==='transferencia')return reply({id:o.id,importe:TOTAL,transferencia});
    const pref=await proveedor(env,'/checkout/preferences',{method:'POST',headers:{'X-Idempotency-Key':o.id},body:JSON.stringify({
      external_reference:o.id,metadata:{comercio},items:[{title:'Paquete de acceso a CV autorizados',quantity:1,currency_id:'ARS',unit_price:TOTAL}]
    })});
    const checkout=new URL(pref.init_point);
    if(checkout.origin!=='https://www.mercadopago.com.ar' || String(pref.collector_id)!==o.destino)return fail('DESTINO_NO_VALIDADO');
    return reply({id:o.id,importe:TOTAL,checkout:checkout.href});
  }
  const id=path.slice(base.length+1);
  if(!/^[0-9a-f-]{36}$/.test(id))return fail('NO_DISPONIBLE',404);
  const o=await db.prepare('SELECT * FROM emp_paquetes WHERE id=?').bind(id).first();
  if(!o || (!admin && o.comercio!==comercio))return fail('NO_DISPONIBLE',404);
  if(o.estado==='acreditada')return reply({estado:o.estado});
  let ref;
  if(o.medio==='mercadopago'){
    if(!env.MP_ACCESS_TOKEN||env.MP_COLLECTOR_ID!==o.destino)return fail('DESTINO_NO_VALIDADO');
    const pagos=await proveedor(env,'/v1/payments/search?external_reference='+encodeURIComponent(id)+'&status=approved');
    for(const item of pagos.results||[]){
      if(!/^\d+$/.test(String(item.id)))continue;
      const pago=await proveedor(env,'/v1/payments/'+item.id);
      if(verificaPago(pago,o)){ref=String(pago.id);break;}
    }
  } else if(admin && b.confirmo==='ACREDITADA_EN_BANCO' && b.importe===TOTAL && b.moneda==='ARS' &&
    b.comercio===o.comercio && env.TRANSFERENCIA_DESTINO_VERIFICADO===o.destino && typeof b.referencia==='string' && /^[\w.-]{6,80}$/.test(b.referencia)){
    ref=b.referencia;
  }
  if(!ref)return fail('SIN_ACREDITACION');
  return acreditar(db,o,ref,cvDisponible);
}
async function acreditar(db,o,ref,cvDisponible) {
  let disponible=true;
  for(const codigo of JSON.parse(o.perfiles)){
    if(!await cvDisponible(codigo)){disponible=false;break;}
  }
  const acreditar=db.prepare(`UPDATE emp_paquetes SET estado='acreditada',referencia=?
    WHERE id=? AND estado='pendiente' AND referencia IS NULL AND ?=1
    AND NOT EXISTS (SELECT 1 FROM json_each(emp_paquetes.perfiles) i
      LEFT JOIN emp_candidatos c ON c.codigo=i.value LEFT JOIN emp_cv v ON v.codigo=i.value
      WHERE c.autorizacion IS NOT 'vigente' OR v.codigo IS NULL)`).bind(ref,o.id,Number(disponible));
  const devolver=db.prepare(`INSERT INTO emp_paquetes_devoluciones(orden,medio,referencia)
    SELECT id,medio,? FROM emp_paquetes WHERE id=? AND estado='pendiente' AND referencia IS NULL
    ON CONFLICT(orden) DO NOTHING`).bind(ref,o.id);
  await db.batch([acreditar,devolver]);
  const actual=await db.prepare('SELECT estado FROM emp_paquetes WHERE id=?').bind(o.id).first();
  return reply({estado:actual.estado==='acreditada'?'acreditada':'devolución pendiente'});
}

export async function webhookPago(req,env,db,cvDisponible) {
  if(req.method!=='POST')return fail('METODO',405);
  if(!env.MP_WEBHOOK_SECRET||!env.MP_ACCESS_TOKEN||!env.MP_COLLECTOR_ID)return fail('CERRADO',503);
  const query=new URL(req.url).searchParams;
  const id=query.get('data.id');
  const requestId=req.headers.get('x-request-id');
  const fields=(req.headers.get('x-signature')||'').split(',').map(x=>x.trim().split('='));
  const signature=Object.fromEntries(fields);
  if(query.getAll('data.id').length!==1||!/^\d{1,24}$/.test(id||'')||!requestId||!/^[\w-]{1,160}$/.test(requestId)||
     fields.length!==Object.keys(signature).length||!/^\d{10}(?:\d{3})?$/.test(signature.ts||'')||!/^[0-9a-f]{64}$/i.test(signature.v1||''))return fail('FIRMA',401);
  const instant=Number(signature.ts)*(signature.ts.length===10?1000:1);
  if(Math.abs(Date.now()-instant)>300000)return fail('FIRMA',401);
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(env.MP_WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const bytes=Uint8Array.from(signature.v1.match(/../g),h=>parseInt(h,16));
  const manifest='id:'+id+';request-id:'+requestId+';ts:'+signature.ts+';';
  if(!await crypto.subtle.verify('HMAC',key,bytes,enc.encode(manifest)))return fail('FIRMA',401);
  // The signed resource ID is the only input used to retrieve the payment.
  const pago=await proveedor(env,'/v1/payments/'+id);
  if(String(pago.id)!==id||typeof pago.external_reference!=='string')return reply({recibido:true});
  const o=await db.prepare('SELECT * FROM emp_paquetes WHERE id=?').bind(pago.external_reference).first();
  if(!o||o.medio!=='mercadopago'||o.destino!==env.MP_COLLECTOR_ID||!verificaPago(pago,o)||o.estado==='acreditada')return reply({recibido:true});
  const result=await acreditar(db,o,id,cvDisponible);
  return result.ok?reply({recibido:true}):fail('REQUIERE_REVISION',503);
}

export async function esquemaPaquetes(db){
  return !!await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='emp_paquetes_devoluciones'").first();
}
