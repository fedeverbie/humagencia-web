const $ = (id) => document.getElementById(id);
const API = '/piloto/api/';
const pesos = (n) => 'ARS ' + Number(n).toLocaleString('es-AR');
async function api(path, opts = {}) {
  const res = await fetch(API + path, { credentials: 'same-origin', headers: opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}, ...opts });
  let data = {}; try { data = await res.json(); } catch { /* vacío */ }
  return { status: res.status, data };
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
function n(tag, text, attrs = {}) { const e = document.createElement(tag); if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }
function boton(text, fn) { const b = n('button', text, { type: 'button' }); b.onclick = fn; return b; }
function fila(...celdas) { const tr = n('tr'); for (const c of celdas) { const td = n('td'); td.append(...[].concat(c).map((x) => typeof x === 'string' ? document.createTextNode(x) : x)); tr.append(td); } return tr; }
let directorio = [];

$('ingreso').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await post('admin/ingresar', { clave: $('clave').value });
  $('clave').value = '';
  if (r.status === 200) return cargar();
  $('ingresoError').hidden = false;
  $('ingresoError').textContent = r.status === 429 ? 'Demasiados intentos: esperá 15 minutos.' : 'Clave incorrecta.';
});
$('salir').onclick = async () => { await post('salir'); location.reload(); };
$('recargar').onclick = () => cargar();

async function cargar() {
  const r = await api('admin/resumen');
  if (r.status !== 200) { $('ingreso').hidden = false; $('panel').hidden = true; return; }
  $('ingreso').hidden = true; $('panel').hidden = false;
  const d = r.data;
  await paquetesPendientes();
  const vendibles = d.candidatos.filter((c) => c.autorizacion === 'vigente' && c.cv_bytes).length;
  $('estado').replaceChildren(
    n('li', d.config.precio ? 'Precio: ' + pesos(d.config.precio) : 'Precio: sin definir (no se puede comprar)'),
    n('li', d.config.transferencia ? 'Transferencia: configurada' : 'Transferencia: sin datos (no se puede comprar)'),
    n('li', d.config.cifrado ? 'Cifrado de CV: activo' : 'Cifrado de CV: falta el secreto CV_KEY en Cloudflare (no se pueden cargar CV)'),
    n('li', `Perfiles con autorización vigente: ${d.candidatos.filter((c) => c.autorizacion === 'vigente').length} · con CV cargado y a la venta: ${vendibles}`));
  $('precio').value = d.config.precio || '';
  $('titular').value = d.config.transferencia?.titular || '';
  $('alias').value = d.config.transferencia?.alias || '';
  $('cbu').value = d.config.transferencia?.cbu || '';
  $('ordenes').replaceChildren(...d.ordenes.map((o) => fila(o.id + '\n' + o.creada.slice(0, 16).replace('T', ' '), o.comercio_nombre + ' (' + o.comercio_id + ')', o.candidato, pesos(o.precio), o.estado + (o.nota ? ' — ' + o.nota : ''),
    o.estado === 'pendiente' ? [boton('Acreditada', () => acreditar(o)), ' ', boton('Rechazar', () => rechazar(o))] : '')));
  if (!d.ordenes.length) $('ordenes').append(fila('Sin órdenes', '', '', '', '', ''));
  $('accesos').replaceChildren(...d.accesos.map((a) => fila(a.comercio_nombre + ' (' + a.comercio_id + ')' + (a.ubicado ? '' : ' · sin ubicación'), a.creado.slice(0, 10), a.revocado ? 'Revocado' : 'Activo',
    a.revocado ? '' : boton('Revocar', async () => { if (confirm('¿Revocar el código de ' + a.comercio_nombre + '?')) { await post('admin/accesos/' + a.id + '/revocar'); cargar(); } }))));
  $('candidatos').replaceChildren(...d.candidatos.map((c) => fila(c.codigo, 'Fila ' + c.ref_fila + ' · ' + c.autorizacion_fecha.slice(0, 10) + ' · envío ' + c.ref_envio, c.oficio + ' · ' + c.tarea + ' · ' + c.zona, c.autorizacion !== 'vigente' ? 'Autorización ' + c.autorizacion : (c.cv_bytes ? 'Cargado (' + Math.round(c.cv_bytes / 1024) + ' KB)' : 'Sin cargar'),
    c.autorizacion === 'vigente' ? [subir(c), ' ', boton('Revocar autorización', async () => { if (confirm('Esto saca el perfil ' + c.codigo + ' de la venta, borra su CV cifrado y corta los accesos. ¿Seguir?')) { await post('admin/candidatos/' + c.codigo + '/revocar'); cargar(); } })] : '')));
  $('avisos').replaceChildren(...d.avisos.map((a) => n('li', a.creado.slice(0, 16).replace('T', ' ') + ' · ' + a.texto + ' · correo: ' + a.correo)));
  if (!directorio.length) {
    directorio = await fetch('/piloto/directorio.json').then((x) => x.json());
    $('comercios').replaceChildren(...directorio.map((c) => n('option', null, { value: c.name + ' · ' + c.id })));
  }
}
function subir(c) {
  const label = n('label', 'Cargar CV ', { class: 'nota' });
  const input = n('input', null, { type: 'file', accept: '.pdf,.docx,.doc,.jpg,.jpeg,.png' });
  input.onchange = async () => {
    const f = input.files[0]; if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    const r = await api('admin/candidatos/' + c.codigo + '/cv?ext=' + encodeURIComponent(ext), { method: 'POST', body: await f.arrayBuffer() });
    alert(r.status === 200 ? 'CV cifrado y guardado.' : 'No se pudo cargar: ' + (r.data.error || r.status));
    cargar();
  };
  label.append(input);
  return label;
}
async function acreditar(o) {
  const ok = prompt(`Orden ${o.id}: ${pesos(o.precio)} de ${o.comercio_nombre}.\n¿Viste el dinero ACREDITADO en la cuenta? Un comprobante no alcanza.\nEscribí ACREDITADA para confirmar:`);
  if (ok !== 'ACREDITADA') return;
  const nota = prompt('Nota opcional (por ejemplo, fecha de acreditación):') || '';
  const r = await post('admin/ordenes/' + o.id + '/acreditar', { confirmo: 'ACREDITADA', nota });
  alert(r.data.estado === 'acreditada' ? 'Acreditada. Se habilitó el CV ' + o.candidato + ' solo para ' + o.comercio_nombre + '.' : 'No se habilitó el acceso: ' + (r.data.motivo || r.data.error) + '. Corresponde devolver el dinero.');
  cargar();
}
async function rechazar(o) {
  const nota = prompt('Motivo del rechazo de ' + o.id + ':'); if (nota === null) return;
  await post('admin/ordenes/' + o.id + '/rechazar', { nota }); cargar();
}
$('config').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await post('admin/config', { precio: $('precio').value.trim() || null, titular: $('titular').value, alias: $('alias').value, cbu: $('cbu').value.trim() });
  $('configOk').textContent = r.status === 200 ? 'Guardado.' : 'Error: ' + r.data.error;
  cargar();
});
$('nuevoAcceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = ($('buscaComercio').value.match(/E-\d{5}$/) || [])[0];
  if (!id) return alert('Elegí un comercio de la lista.');
  const r = await post('admin/accesos', { comercio: id });
  if (r.status !== 201) return alert('Error: ' + r.data.error);
  $('codigoNuevo').hidden = false;
  $('codigoNuevo').textContent = `Código para ${r.data.nombre}: ${r.data.codigo} — se muestra una sola vez. Entregalo al comercio por un canal privado.`;
  $('buscaComercio').value = '';
  cargar();
});
cargar();

async function paquetesPendientes(){
  const res=await api('admin/paquetes');
  if(res.status!==200)return;
  const box=$('paquetesAdmin')||n('section',null,{id:'paquetesAdmin'});
  $('panel').append(box);box.replaceChildren(n('h3','Paquetes de CV'));
  for(const o of res.data.ordenes){
    const row=n('p',o.id+' · '+o.comercio+' · '+pesos(o.precio)+' · '+o.medio+' · '+o.estado+' ');
    if(o.estado==='pendiente')row.append(boton(o.medio==='mercadopago'?'Consultar acreditación en Mercado Pago':'Confirmar ingreso bancario',async()=>{
      let body={};
      if(o.medio==='transferencia'){
        if(!confirm('¿Verificaste en la cuenta receptora el ingreso de ARS 10.000 correspondiente a esta orden y comercio?'))return;
        const referencia=prompt('Referencia única del movimiento acreditado en el banco');
        if(!referencia)return;
        body={confirmo:'ACREDITADA_EN_BANCO',importe:10000,moneda:'ARS',comercio:o.comercio,referencia};
      }
      const r=await post('admin/paquetes/'+o.id,body);
      if(r.data.estado==='acreditada')cargar();else row.append(' Revisar acreditación, destino y autorización antes de entregar.');
    }));
    box.append(row);
  }
}
