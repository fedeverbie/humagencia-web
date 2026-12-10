// «Buscá personal cerca de tu comercio»: ingreso del comercio, tarjetas con candado, orden y estado.
// El navegador nunca recibe CV, claves ni datos personales: todo se valida en /piloto/api/.
const $ = (id) => document.getElementById(id);
const API = '/piloto/api/';
const MOTIVOS = {
  PRECIO_NO_CONFIGURADO: 'Este perfil todavía no está a la venta: falta definir el precio.',
  PAGO_NO_CONFIGURADO: 'Este perfil todavía no está a la venta: falta habilitar el medio de pago.',
  CV_NO_CARGADO: 'Este perfil todavía no está disponible para compra.',
  CIFRADO_NO_CONFIGURADO: 'Este perfil todavía no está disponible para compra.',
  SIN_AUTORIZACION: 'Este perfil ya no está disponible.',
};
const ESTADOS = { pendiente: 'Pago pendiente de acreditación', acreditada: 'Acreditada: acceso habilitado', rechazada: 'Rechazada', no_habilitable: 'No habilitable: HumagencIA te devuelve el dinero' };
const pesos = (n) => 'ARS ' + Number(n).toLocaleString('es-AR');
let ficha = null, sesion = null, habilitado = false;

async function api(path, opts = {}) {
  const res = await fetch(API + path, { credentials: 'same-origin', headers: opts.body ? { 'Content-Type': 'application/json' } : {}, ...opts });
  let data = {};
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  return { status: res.status, data };
}
function nodo(tag, text, attrs = {}) {
  const n = document.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = text;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

const directorioEstatico = location.origin === 'https://humagencia.com.ar';

async function iniciar() {
  if (directorioEstatico) return;
  const e = await api('estado').catch(() => ({ data: {} }));
  habilitado = e.data?.empresas === true;
  if (!habilitado) return;
  const s = await api('empresa/sesion');
  sesion = s.status === 200 ? s.data.comercio : null;
  pintar();
}

function pintar() {
  if (!ficha) return;
  if (directorioEstatico) {
    if (!/^E-\d{5}$/.test(ficha.id)) return;
    const destino = new URL('https://humagencia-web.pages.dev/piloto/');
    destino.searchParams.set('comercio', ficha.id);
    $('empEstado').replaceChildren(nodo('a', 'Ingresar al portal de empresas de HumagencIA', {
      href: destino.href, referrerpolicy: 'no-referrer'
    }));
    return;
  }
  if (!habilitado) return;
  $('empEstado').hidden = true;
  $('empIngreso').hidden = !!sesion;
  $('empPanel').hidden = !sesion;
  if (!sesion) return;
  $('empNombre').textContent = sesion.nombre;
  const otra = sesion.id !== ficha.id;
  $('empOtra').hidden = !otra;
  $('empBusqueda').hidden = otra;
  if (otra) {
    $('empOtra').replaceChildren('Tu código corresponde a otro comercio. ', nodo('a', 'Ir a mi comercio', { href: '?comercio=' + encodeURIComponent(sesion.id) }));
    return;
  }
  buscar();
  ordenes();
}

$('empIngreso').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const r = await api('empresa/ingresar', { method: 'POST', body: JSON.stringify({ codigo: $('empCodigo').value, comercio: ficha?.id }) });
  if (r.status === 200) { sesion = r.data.comercio; $('empCodigo').value = ''; pintar(); return; }
  alertaIngreso(r.status === 429 ? 'Demasiados intentos. Probá de nuevo en 15 minutos.' : 'El código no corresponde a este comercio.');
});
function alertaIngreso(texto) {
  let p = $('empError');
  if (!p) { p = nodo('p', '', { id: 'empError', class: 'aviso', role: 'alert' }); $('empIngreso').append(p); }
  p.textContent = texto;
}
$('empSalir').addEventListener('click', async () => { await api('salir', { method: 'POST', body: '{}' }); sesion = null; $('empDetalle').hidden = true; pintar(); });
$('empBuscar').addEventListener('click', () => buscar());

async function buscar() {
  const q = new URLSearchParams({ tarea: $('empTarea').value, radio: $('empRadio').value });
  const r = await api('empresa/tarjetas?' + q);
  if (r.status === 401) { sesion = null; pintar(); return; }
  const sel = $('empTarea'), actual = sel.value;
  if (sel.options.length <= 1) for (const o of r.data.oficios || []) sel.append(nodo('option', o, { value: o }));
  sel.value = actual;
  const lista = r.data.tarjetas || [];
  $('empConteo').textContent = lista.length ? lista.length + (lista.length === 1 ? ' perfil' : ' perfiles') + ' con autorización para compartir su CV.' : 'No hay perfiles autorizados con esos filtros.';
  if (r.data.comercio && !r.data.comercio.ubicado) $('empConteo').textContent += ' La ubicación de tu comercio está pendiente: la cercanía se calcula por localidad.';
  $('empTarjetas').replaceChildren(...lista.map(tarjeta));
}

function tarjeta(t) {
  const li = nodo('li', null, { class: 'tarjeta' });
  li.append(nodo('h5', '🔒 Perfil ' + t.perfil), nodo('p', t.oficio + ' · ' + t.tarea), nodo('p', 'Zona: ' + t.zona + ' · ' + t.distancia));
  if (t.miEstado) li.append(nodo('p', ESTADOS[t.miEstado], { class: t.miEstado === 'acreditada' ? 'ok' : 'aviso' }));
  const b = nodo('button', t.miEstado === 'acreditada' ? 'Ver acceso' : 'Ver precio', { type: 'button' });
  b.onclick = () => verDetalle(t.perfil);
  li.append(b);
  return li;
}

async function verDetalle(perfil) {
  const r = await api('empresa/tarjetas/' + encodeURIComponent(perfil));
  const box = $('empDetalle');
  box.hidden = false;
  if (r.status !== 200) { box.replaceChildren(nodo('p', 'Este perfil no está disponible.', { class: 'aviso' })); return; }
  const d = r.data;
  const partes = [nodo('h4', '🔒 Perfil ' + d.perfil), nodo('p', d.oficio + ' · ' + d.tarea), nodo('p', 'Zona: ' + d.zona + ' · ' + d.distancia)];
  if (d.orden) partes.push(...estadoOrden(d.orden, d.perfil));
  else if (d.compraDisponible) {
    partes.push(nodo('p', 'Precio del acceso a este CV:'), nodo('p', pesos(d.precio), { class: 'precio' }),
      nodo('p', 'Pagás una sola vez por este perfil. El CV se abre solo para tu comercio, cuando HumagencIA confirma que el pago se acreditó.', { class: 'nota' }));
    const b = nodo('button', 'Comprar acceso a este CV', { type: 'button' });
    b.onclick = async () => {
      b.disabled = true;
      const o = await api('empresa/tarjetas/' + encodeURIComponent(d.perfil) + '/orden', { method: 'POST', body: '{}' });
      if (o.status === 200 || o.status === 201) { await verDetalle(d.perfil); ordenes(); buscar(); }
      else { b.disabled = false; box.append(nodo('p', MOTIVOS[o.data.error] || 'No se pudo crear la orden. Probá de nuevo más tarde.', { class: 'aviso', role: 'alert' })); }
    };
    partes.push(b);
  } else partes.push(nodo('p', MOTIVOS[d.motivo] || 'Este perfil todavía no está disponible para compra.', { class: 'aviso' }));
  const cerrar = nodo('button', 'Cerrar', { type: 'button' });
  cerrar.onclick = () => { box.hidden = true; };
  partes.push(cerrar);
  box.replaceChildren(...partes);
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function estadoOrden(o, perfil) {
  const out = [nodo('p', 'Orden ' + o.id + ' · ' + pesos(o.precio) + ' · ' + ESTADOS[o.estado], { class: o.estado === 'acreditada' ? 'ok' : 'aviso' })];
  if (o.estado === 'pendiente' && o.transferencia) {
    const dl = nodo('dl');
    for (const [k, v] of [['Monto', pesos(o.precio)], ['Titular', o.transferencia.titular], ['Alias', o.transferencia.alias], ['CBU', o.transferencia.cbu], ['Concepto o referencia', o.id]]) {
      if (v) dl.append(nodo('dt', k), nodo('dd', v));
    }
    out.push(nodo('p', 'Pagá por transferencia bancaria:'), dl,
      nodo('p', 'El acceso se habilita cuando HumagencIA confirma que el dinero se acreditó en su cuenta. Un comprobante de transferencia no habilita el acceso.', { class: 'nota' }));
  }
  if (o.estado === 'acreditada') out.push(nodo('a', 'Descargar CV', { href: API + 'empresa/cv/' + encodeURIComponent(perfil), download: 'CV-' + perfil, rel: 'noopener' }));
  return out;
}

async function ordenes() {
  const r = await api('empresa/ordenes');
  const lista = r.data.ordenes || [];
  $('empOrdenes').replaceChildren(...(lista.length ? lista.map((o) => {
    const li = nodo('li', o.id + ' · Perfil ' + o.perfil + ' · ' + pesos(o.precio) + ' · ' + ESTADOS[o.estado] + ' ');
    const b = nodo('button', 'Ver', { type: 'button' });
    b.onclick = () => verDetalle(o.perfil);
    li.append(b);
    return li;
  }) : [nodo('li', 'Todavía no hiciste pedidos.')]));
}

document.addEventListener('hag:ficha', (ev) => { ficha = ev.detail; $('empDetalle').hidden = true; pintar(); });
iniciar();
