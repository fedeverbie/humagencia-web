import { paquetes, webhookPago, esquemaPaquetes } from './paquetes.mjs';
// HumagencIA — «Buscá personal cerca de tu comercio»: compra de acceso a un CV individual.
//
// Reglas que este módulo hace cumplir en el SERVIDOR, en cada pedido:
// - La empresa entra con un código que emite Federico, ligado a UNA ficha del directorio (E-xxxxx).
// - Las tarjetas muestran solo código opaco, tarea, oficio, zona aproximada y distancia aproximada.
//   Nunca nombre, teléfono, correo, edad, domicilio ni archivo.
// - Sin precio configurado por Federico o sin datos de transferencia no se crean órdenes.
// - Una sola orden activa por comercio y perfil. No se crea orden si el CV no puede abrirse.
// - Un comprobante no habilita nada: el acceso se otorga solo cuando Federico marca la orden acreditada,
//   y en ese momento se revalida la autorización del candidato y que el CV cifrado se pueda abrir.
// - El CV se guarda cifrado (AES-256-GCM, clave derivada del secreto CV_KEY de Cloudflare). La clave
//   nunca sale del servidor y el archivo cifrado nunca se sirve. El CV se descifra solo para la empresa
//   con permiso vigente y autorización vigente del candidato.

const enc = new TextEncoder();
const NOW = () => new Date().toISOString();
const DAY = 86400000;
const EMP_TTL = 30 * DAY;
const ADM_TTL = 12 * 3600000;
const MAX_CV = 1800000;
const TIPOS = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
const COD_RE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const PERFIL_RE = /^P-[A-Z0-9]{6}$/;
const ORDEN_RE = /^ORD-[A-Z0-9]{8}$/;
const COMERCIO_RE = /^E-\d{5}$/;
export const AUTORIZACION_TEXTO = 'Opcional: autorizo a compartir con empresas que busquen personal mi CV, mis datos de contacto y mi zona aproximada (barrio o localidad) para ubicarme en el mapa de candidatos. Nunca se muestra mi dirección.';

export async function sha256Hex(data) {
  const buf = typeof data === 'string' ? enc.encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function randomChars(n, alphabet) {
  const out = []; const bytes = crypto.getRandomValues(new Uint8Array(n * 2));
  for (const b of bytes) { if (b < 256 - (256 % alphabet.length)) out.push(alphabet[b % alphabet.length]); if (out.length === n) break; }
  return out.length === n ? out.join('') : randomChars(n, alphabet);
}
const ALFA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const nuevoCodigoEmpresa = () => [0, 1, 2].map(() => randomChars(4, ALFA)).join('-');
const nuevoToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const nuevaOrden = () => 'ORD-' + randomChars(8, ALFA);
export const nuevoPerfil = () => 'P-' + randomChars(6, ALFA);

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', ...extra } });
}
const err = (code, status = 400) => json({ error: code }, status);
function cookie(req, name) {
  return (req.headers.get('Cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='))?.slice(name.length + 1) || '';
}
const setCookie = (name, value, maxAgeS) => `${name}=${value}; Path=/piloto/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeS}`;
const CK_EMP = 'hag_emp', CK_ADM = 'hag_adm';

// ---------- Cifrado ----------
async function claveCV(env) {
  const secret = env.CV_KEY;
  if (typeof secret !== 'string' || secret.length < 32) return null;
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('humagencia-cv-v1'), info: enc.encode('cv-aes-256-gcm') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function cifrar(env, codigo, bytes) {
  const key = await claveCV(env); if (!key) throw new Error('SIN_CLAVE');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const datos = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(codigo) }, key, bytes));
  return { iv, datos };
}
async function descifrar(env, codigo, row) {
  const key = await claveCV(env); if (!key) return null;
  try {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(row.iv), additionalData: enc.encode(codigo) }, key, new Uint8Array(row.datos)));
    return (await sha256Hex(plain)) === row.sha256 ? plain : null;
  } catch { return null; }
}

// ---------- Utilidades de datos ----------
async function config(db) {
  const { results } = await db.prepare('SELECT clave, valor FROM emp_config').all();
  return Object.fromEntries(results.map((r) => [r.clave, r.valor]));
}
function precio(cfg) { const n = Number(cfg.precio_ars); return Number.isInteger(n) && n > 0 ? n : null; }
function transferencia(cfg) {
  const t = { titular: cfg.transf_titular || '', alias: cfg.transf_alias || '', cbu: cfg.transf_cbu || '' };
  return t.titular && (t.alias || t.cbu) ? t : null;
}
async function auditar(db, actor, accion, detalle = '') {
  await db.prepare('INSERT INTO emp_auditoria(creado,actor,accion,detalle) VALUES(?,?,?,?)').bind(NOW(), actor, accion, detalle).run();
}
async function limitar(db, clave, max, ventanaMs) {
  const now = Date.now();
  const row = await db.prepare('SELECT n, desde FROM emp_limites WHERE clave=?').bind(clave).first();
  if (!row || now - row.desde > ventanaMs) { await db.prepare('INSERT INTO emp_limites(clave,n,desde) VALUES(?,1,?) ON CONFLICT(clave) DO UPDATE SET n=1, desde=excluded.desde').bind(clave, now).run(); return true; }
  if (row.n >= max) return false;
  await db.prepare('UPDATE emp_limites SET n=n+1 WHERE clave=?').bind(clave).run();
  return true;
}
function km(a, b) {
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function banda(d) {
  if (d === null) return { banda: 'sin_distancia', texto: 'Distancia no calculable' };
  if (d <= 3) return { banda: 3, texto: 'A menos de 3 km (aprox.)' };
  if (d <= 6) return { banda: 6, texto: 'Entre 3 y 6 km (aprox.)' };
  if (d <= 10) return { banda: 10, texto: 'Entre 6 y 10 km (aprox.)' };
  return { banda: 99, texto: 'A más de 10 km (aprox.)' };
}
async function leerJSON(req, max = 8192) {
  const raw = await req.text();
  if (raw.length > max) throw new Error('GRANDE');
  return raw ? JSON.parse(raw) : {};
}

// ---------- Sesiones ----------
async function sesion(req, db, tipo) {
  const token = cookie(req, tipo === 'admin' ? CK_ADM : CK_EMP);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const s = await db.prepare('SELECT * FROM emp_sesiones WHERE token_hash=? AND tipo=?').bind(await sha256Hex(token), tipo).first();
  if (!s || s.vence <= Date.now()) return null;
  if (tipo === 'admin') return { admin: true };
  const acceso = await db.prepare('SELECT * FROM emp_accesos WHERE id=? AND revocado IS NULL').bind(s.acceso_id).first();
  return acceso ? { acceso } : null;
}
async function crearSesion(db, tipo, accesoId, ttl) {
  const token = nuevoToken();
  await db.prepare('DELETE FROM emp_sesiones WHERE vence<=?').bind(Date.now()).run();
  await db.prepare('INSERT INTO emp_sesiones(token_hash,tipo,acceso_id,creado,vence) VALUES(?,?,?,?,?)').bind(await sha256Hex(token), tipo, accesoId, NOW(), Date.now() + ttl).run();
  return token;
}

// ---------- Elegibilidad ----------
async function candidatoVendible(env, db, codigo) {
  const c = await db.prepare('SELECT * FROM emp_candidatos WHERE codigo=?').bind(codigo).first();
  if (!c || c.autorizacion !== 'vigente') return { ok: false, motivo: 'SIN_AUTORIZACION', c };
  const cv = await db.prepare('SELECT codigo FROM emp_cv WHERE codigo=?').bind(codigo).first();
  if (!cv) return { ok: false, motivo: 'CV_NO_CARGADO', c };
  if (!(await claveCV(env))) return { ok: false, motivo: 'CIFRADO_NO_CONFIGURADO', c };
  return { ok: true, c };
}

// ---------- Aviso administrativo ----------
// Canal existente: casilla de la agencia mediante el script «Autopista MAILER» (acción notify-admin,
// destinatario fijo del lado del script). Si el script todavía no admite la acción, el aviso queda en el
// panel con correo='pendiente'. El texto nunca incluye CV ni datos del candidato.
async function hmacHex(key, message) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(message)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export async function avisar(env, db, tipo, texto, idem, fetcher = fetch) {
  const ins = await db.prepare('INSERT INTO emp_avisos(creado,tipo,texto,correo) VALUES(?,?,?,?)').bind(NOW(), tipo, texto, 'pendiente').run();
  const id = ins?.meta?.last_row_id ?? ins?.lastInsertRowid;
  let estado = 'pendiente';
  try {
    const row = env.AUTOPISTA_DB && await env.AUTOPISTA_DB.prepare("SELECT valor FROM cabina_config WHERE clave='hmac'").first();
    const url = env.MAILER_URL || '';
    if (row?.valor?.length >= 32 && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
      const payload = JSON.stringify({ action: 'notify-admin', ts: Date.now(), nonce: nuevoToken(), idempotencyKey: await sha256Hex(idem), tipo, texto });
      const res = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload, sig: await hmacHex(row.valor, payload) }), redirect: 'follow' });
      const out = await res.json().catch(() => ({}));
      estado = res.ok && out.sent === true ? 'enviado' : 'pendiente: ' + String(out.error || res.status).slice(0, 30);
    } else estado = 'pendiente: sin canal';
  } catch { estado = 'pendiente: error'; }
  if (id) await db.prepare('UPDATE emp_avisos SET correo=? WHERE id=?').bind(estado, id).run();
  return estado;
}

// ---------- Rutas de empresa ----------
async function tarjetas(env, db, ses, url) {
  const tarea = (url.searchParams.get('tarea') || '').slice(0, 40);
  const radio = Number(url.searchParams.get('radio') || 0);
  const { results } = await db.prepare("SELECT c.codigo,c.tarea,c.oficio,c.zona,c.localidad,c.lat,c.lng,(SELECT 1 FROM emp_cv v WHERE v.codigo=c.codigo) AS tiene_cv FROM emp_candidatos c WHERE c.autorizacion='vigente'").all();
  const { results: propias } = await db.prepare("SELECT candidato, estado FROM emp_ordenes WHERE comercio_id=? AND estado IN ('pendiente','acreditada')").bind(ses.acceso.comercio_id).all();
  const estados = Object.fromEntries(propias.map((o) => [o.candidato, o.estado]));
  const cfg = await config(db);
  const vendible = !!(precio(cfg) && transferencia(cfg) && await claveCV(env));
  const origen = { lat: ses.acceso.lat, lng: ses.acceso.lng };
  const out = [];
  for (const c of results) {
    if (tarea && c.oficio !== tarea) continue;
    const d = km(origen, c);
    const b = banda(d);
    if (d === null) { if (c.localidad !== ses.acceso.localidad && radio) continue; }
    else if (radio && d > radio) continue;
    out.push({ perfil: c.codigo, tarea: c.tarea, oficio: c.oficio, zona: c.zona, distancia: b.texto, orden: d ?? 999, disponible: vendible && !!c.tiene_cv, miEstado: estados[c.codigo] || null });
  }
  out.sort((a, b) => a.orden - b.orden || a.perfil.localeCompare(b.perfil));
  const oficios = [...new Set(results.map((c) => c.oficio))].sort((a, b) => a.localeCompare(b, 'es'));
  return json({ comercio: { id: ses.acceso.comercio_id, nombre: ses.acceso.comercio_nombre, ubicado: Number.isFinite(ses.acceso.lat) }, oficios, tarjetas: out.map(({ orden, ...t }) => t) });
}

async function detalle(env, db, ses, codigo) {
  if (!PERFIL_RE.test(codigo)) return err('PERFIL_INVALIDO', 404);
  const v = await candidatoVendible(env, db, codigo);
  if (!v.c || v.c.autorizacion !== 'vigente') return err('PERFIL_NO_DISPONIBLE', 404);
  const cfg = await config(db);
  const p = precio(cfg), t = transferencia(cfg);
  const orden = await db.prepare("SELECT id, estado, precio FROM emp_ordenes WHERE comercio_id=? AND candidato=? AND estado IN ('pendiente','acreditada')").bind(ses.acceso.comercio_id, codigo).first();
  const d = km({ lat: ses.acceso.lat, lng: ses.acceso.lng }, v.c);
  return json({ perfil: codigo, tarea: v.c.tarea, oficio: v.c.oficio, zona: v.c.zona, distancia: banda(d).texto,
    precio: p, moneda: 'ARS', compraDisponible: false, motivo: v.ok ? (p ? (t ? null : 'PAGO_NO_CONFIGURADO') : 'PRECIO_NO_CONFIGURADO') : v.motivo,
    orden: orden ? { id: orden.id, estado: orden.estado, precio: orden.precio, transferencia: orden.estado === 'pendiente' ? t : null } : null });
}

async function crearOrden(env, db, ses, codigo) {
  if (!PERFIL_RE.test(codigo)) return err('PERFIL_INVALIDO', 404);
  const comercio = ses.acceso.comercio_id;
  const previa = await db.prepare("SELECT id, estado, precio FROM emp_ordenes WHERE comercio_id=? AND candidato=? AND estado IN ('pendiente','acreditada')").bind(comercio, codigo).first();
  const cfg = await config(db);
  const t = transferencia(cfg);
  if (previa) return json({ orden: { id: previa.id, estado: previa.estado, precio: previa.precio, transferencia: previa.estado === 'pendiente' ? t : null }, repetida: true });
  const v = await candidatoVendible(env, db, codigo);
  if (!v.ok) return err(v.motivo, 409);
  const p = precio(cfg);
  if (!p) return err('PRECIO_NO_CONFIGURADO', 409);
  if (!t) return err('PAGO_NO_CONFIGURADO', 409);
  const id = nuevaOrden();
  try {
    await db.prepare("INSERT INTO emp_ordenes(id,acceso_id,comercio_id,candidato,precio,estado,creada,actualizada) VALUES(?,?,?,?,?,'pendiente',?,?)").bind(id, ses.acceso.id, comercio, codigo, p, NOW(), NOW()).run();
  } catch {
    const o = await db.prepare("SELECT id, estado, precio FROM emp_ordenes WHERE comercio_id=? AND candidato=? AND estado IN ('pendiente','acreditada')").bind(comercio, codigo).first();
    if (o) return json({ orden: { id: o.id, estado: o.estado, precio: o.precio, transferencia: o.estado === 'pendiente' ? t : null }, repetida: true });
    throw new Error('ORDEN');
  }
  await auditar(db, 'empresa:' + comercio, 'orden_creada', id + ' ' + codigo);
  await avisar(env, db, 'orden_pendiente', `Nueva orden ${id}: ${ses.acceso.comercio_nombre} (${comercio}) pidió el perfil ${codigo} por ARS ${p}. Pago por transferencia: verificá la acreditación en la cuenta antes de marcarla.`, 'orden-creada-' + id);
  return json({ orden: { id, estado: 'pendiente', precio: p, transferencia: t }, repetida: false }, 201);
}

async function descargarCV(env, db, ses, codigo) {
  if (!PERFIL_RE.test(codigo)) return err('PERFIL_INVALIDO', 404);
  const comercio = ses.acceso.comercio_id;
  const permiso = await db.prepare('SELECT p.orden_id FROM emp_permisos_cv p JOIN emp_ordenes o ON o.id=p.orden_id WHERE p.comercio_id=? AND p.candidato=? AND p.revocado IS NULL AND o.estado=\'acreditada\'').bind(comercio, codigo).first();
  const paquete = !permiso && await esquemaPaquetes(db) && await db.prepare("SELECT emp_paquetes.id AS orden_id FROM emp_paquetes, json_each(emp_paquetes.perfiles) item WHERE comercio=? AND estado='acreditada' AND item.value=? LIMIT 1").bind(comercio,codigo).first();
  if (!permiso && !paquete) return err('SIN_ACCESO', 403);
  const c = await db.prepare('SELECT autorizacion FROM emp_candidatos WHERE codigo=?').bind(codigo).first();
  if (!c || c.autorizacion !== 'vigente') return err('AUTORIZACION_NO_VIGENTE', 403);
  const row = await db.prepare('SELECT * FROM emp_cv WHERE codigo=?').bind(codigo).first();
  if (!row) return err('CV_NO_DISPONIBLE', 409);
  const plain = await descifrar(env, codigo, row);
  if (!plain) return err('CV_NO_DISPONIBLE', 409);
  await auditar(db, 'empresa:' + comercio, 'cv_descargado', codigo + ' ' + (permiso || paquete).orden_id);
  return new Response(plain, { headers: { 'Content-Type': row.tipo, 'Content-Disposition': `attachment; filename="CV-${codigo}.${row.extension}"`, 'Cache-Control': 'no-store, private', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' } });
}

// ---------- Rutas de administración ----------
async function acreditar(env, db, id, nota) {
  const o = await db.prepare('SELECT o.*, a.comercio_nombre FROM emp_ordenes o JOIN emp_accesos a ON a.id=o.acceso_id WHERE o.id=?').bind(id).first();
  if (!o) return err('ORDEN_INEXISTENTE', 404);
  if (o.estado === 'acreditada') return json({ orden: id, estado: 'acreditada', repetida: true });
  if (o.estado !== 'pendiente') return err('ORDEN_NO_PENDIENTE', 409);
  const v = await candidatoVendible(env, db, o.candidato);
  const row = v.ok && await db.prepare('SELECT * FROM emp_cv WHERE codigo=?').bind(o.candidato).first();
  const abre = row && await descifrar(env, o.candidato, row);
  const ahora = NOW();
  if (!abre) {
    await db.prepare("UPDATE emp_ordenes SET estado='no_habilitable', actualizada=?, nota=? WHERE id=? AND estado='pendiente'").bind(ahora, ('Acreditada por Federico, pero el perfil no puede abrirse: ' + (v.motivo || 'CV_ILEGIBLE')).slice(0, 300), id).run();
    await auditar(db, 'admin', 'orden_no_habilitable', id);
    const correo = await avisar(env, db, 'orden_no_habilitable', `Orden ${id} (${o.comercio_nombre}, ${o.comercio_id}): el pago figura acreditado pero el perfil ${o.candidato} ya no puede abrirse (${v.motivo || 'CV ilegible'}). No se habilitó acceso: corresponde devolver ARS ${o.precio}.`, 'orden-nohab-' + id);
    return json({ orden: id, estado: 'no_habilitable', motivo: v.motivo || 'CV_ILEGIBLE', aviso: correo }, 409);
  }
  await db.batch([
    db.prepare("UPDATE emp_ordenes SET estado='acreditada', actualizada=?, nota=? WHERE id=? AND estado='pendiente'").bind(ahora, String(nota || '').slice(0, 300), id),
    db.prepare('INSERT INTO emp_permisos_cv(comercio_id,candidato,orden_id,otorgado) VALUES(?,?,?,?) ON CONFLICT(comercio_id,candidato) DO UPDATE SET orden_id=excluded.orden_id, otorgado=excluded.otorgado, revocado=NULL').bind(o.comercio_id, o.candidato, id, ahora),
    db.prepare('INSERT INTO emp_auditoria(creado,actor,accion,detalle) VALUES(?,?,?,?)').bind(ahora, 'admin', 'orden_acreditada', id + ' ' + o.candidato),
  ]);
  const correo = await avisar(env, db, 'orden_acreditada', `Orden ${id} acreditada (ARS ${o.precio}). Comercio: ${o.comercio_nombre} (${o.comercio_id}). Acceso habilitado: CV del perfil ${o.candidato}, solo para ese comercio.`, 'orden-acreditada-' + id);
  return json({ orden: id, estado: 'acreditada', acceso: { comercio: o.comercio_id, perfil: o.candidato }, aviso: correo });
}

async function cvPaqueteDisponible(env,db,codigo) {
  const v=await candidatoVendible(env,db,codigo);
  if(!v.ok || !v.c.ref_envio || v.c.autorizacion_texto!==AUTORIZACION_TEXTO || !(Date.parse(v.c.autorizacion_fecha)<=Date.now()))return false;
  const row=await db.prepare('SELECT * FROM emp_cv WHERE codigo=?').bind(codigo).first();
  return !!(row && await descifrar(env,codigo,row));
}

async function procesarPaquete(req,env,db,path,comercio) {
  return paquetes({req,env,db,path,comercio,body:()=>leerJSON(req),transferencia:transferencia(await config(db)),
    cvDisponible:codigo=>cvPaqueteDisponible(env,db,codigo)});
}

async function admin(env, db, req, url, path) {
  if (path === 'admin/resumen' && req.method === 'GET') {
    const cfg = await config(db);
    const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
    return json({
      config: { precio: precio(cfg), transferencia: transferencia(cfg), cifrado: !!(await claveCV(env)) },
      accesos: await all('SELECT id, comercio_id, comercio_nombre, localidad, lat IS NOT NULL AS ubicado, creado, revocado FROM emp_accesos ORDER BY creado DESC LIMIT 200'),
      candidatos: await all("SELECT c.codigo, c.tarea, c.oficio, c.zona, c.localidad, c.autorizacion, c.autorizacion_fecha, c.ref_fila, substr(c.ref_envio,1,8) AS ref_envio, (SELECT bytes FROM emp_cv v WHERE v.codigo=c.codigo) AS cv_bytes FROM emp_candidatos c ORDER BY c.ref_fila"),
      ordenes: await all('SELECT o.id, o.comercio_id, a.comercio_nombre, o.candidato, o.precio, o.estado, o.creada, o.actualizada, o.nota FROM emp_ordenes o JOIN emp_accesos a ON a.id=o.acceso_id ORDER BY o.creada DESC LIMIT 200'),
      avisos: await all('SELECT id, creado, tipo, texto, correo FROM emp_avisos ORDER BY id DESC LIMIT 100'),
    });
  }
  if (req.method !== 'POST') return err('NO_DISPONIBLE', 404);
  if (path === 'admin/config') {
    const b = await leerJSON(req);
    const sets = [];
    if ('precio' in b) {
      if (b.precio === null || b.precio === '') sets.push(['precio_ars', '']);
      else { const n = Number(b.precio); if (!Number.isInteger(n) || n < 1 || n > 10000000) return err('PRECIO_INVALIDO'); sets.push(['precio_ars', String(n)]); }
    }
    for (const [k, campo, re] of [['transf_titular', 'titular', /^[\p{L}\p{N} .,'&-]{0,80}$/u], ['transf_alias', 'alias', /^[A-Za-z0-9.-]{0,40}$/], ['transf_cbu', 'cbu', /^(\d{22})?$/]]) {
      if (campo in b) { const v = String(b[campo] ?? '').trim(); if (!re.test(v)) return err('DATO_INVALIDO_' + campo.toUpperCase()); sets.push([k, v]); }
    }
    for (const [k, v] of sets) await db.prepare('INSERT INTO emp_config(clave,valor) VALUES(?,?) ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor').bind(k, v).run();
    await auditar(db, 'admin', 'config', sets.map(([k]) => k).join(','));
    return json({ ok: true });
  }
  if (path === 'admin/accesos') {
    const b = await leerJSON(req);
    if (!COMERCIO_RE.test(b.comercio || '')) return err('COMERCIO_INVALIDO');
    const dir = await directorio(env, url);
    const c = dir.find((x) => x.id === b.comercio);
    if (!c) return err('COMERCIO_INEXISTENTE', 404);
    const codigo = nuevoCodigoEmpresa();
    const id = 'A-' + randomChars(10, ALFA);
    await db.prepare('INSERT INTO emp_accesos(id,comercio_id,comercio_nombre,localidad,lat,lng,codigo_hash,creado) VALUES(?,?,?,?,?,?,?,?)').bind(id, c.id, c.name, c.locality || '', Number.isFinite(c.lat) ? c.lat : null, Number.isFinite(c.lng) ? c.lng : null, await sha256Hex(codigo), NOW()).run();
    await auditar(db, 'admin', 'acceso_creado', id + ' ' + c.id);
    return json({ acceso: id, comercio: c.id, nombre: c.name, codigo, aviso: 'El código se muestra una sola vez. Entregalo al comercio por un canal privado.' }, 201);
  }
  let m;
  if ((m = path.match(/^admin\/accesos\/(A-[A-Z0-9]{10})\/revocar$/))) {
    await db.prepare('UPDATE emp_accesos SET revocado=? WHERE id=? AND revocado IS NULL').bind(NOW(), m[1]).run();
    await db.prepare("DELETE FROM emp_sesiones WHERE tipo='empresa' AND acceso_id=?").bind(m[1]).run();
    await auditar(db, 'admin', 'acceso_revocado', m[1]);
    return json({ ok: true });
  }
  if ((m = path.match(/^admin\/ordenes\/(ORD-[A-Z0-9]{8})\/acreditar$/))) {
    const b = await leerJSON(req);
    if (b.confirmo !== 'ACREDITADA') return err('CONFIRMACION_REQUERIDA');
    return acreditar(env, db, m[1], b.nota);
  }
  if ((m = path.match(/^admin\/ordenes\/(ORD-[A-Z0-9]{8})\/rechazar$/))) {
    const b = await leerJSON(req);
    const r = await db.prepare("UPDATE emp_ordenes SET estado='rechazada', actualizada=?, nota=? WHERE id=? AND estado='pendiente'").bind(NOW(), String(b.nota || '').slice(0, 300), m[1]).run();
    if (!(r?.meta?.changes ?? r?.changes)) return err('ORDEN_NO_PENDIENTE', 409);
    await auditar(db, 'admin', 'orden_rechazada', m[1]);
    return json({ ok: true });
  }
  if ((m = path.match(/^admin\/candidatos\/(P-[A-Z0-9]{6})\/cv$/))) {
    if (!(await claveCV(env))) return err('CIFRADO_NO_CONFIGURADO', 409);
    const c = await db.prepare('SELECT codigo FROM emp_candidatos WHERE codigo=?').bind(m[1]).first();
    if (!c) return err('PERFIL_INEXISTENTE', 404);
    const ext = (url.searchParams.get('ext') || '').toLowerCase();
    if (!TIPOS[ext]) return err('TIPO_NO_ADMITIDO');
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_CV) return err('TAMANO_NO_ADMITIDO');
    const { iv, datos } = await cifrar(env, m[1], bytes);
    await db.prepare('INSERT INTO emp_cv(codigo,iv,datos,tipo,extension,bytes,sha256,cargado) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(codigo) DO UPDATE SET iv=excluded.iv, datos=excluded.datos, tipo=excluded.tipo, extension=excluded.extension, bytes=excluded.bytes, sha256=excluded.sha256, cargado=excluded.cargado')
      .bind(m[1], iv, datos, TIPOS[ext], ext === 'jpeg' ? 'jpg' : ext, bytes.length, await sha256Hex(bytes), NOW()).run();
    await auditar(db, 'admin', 'cv_cargado', m[1]);
    return json({ ok: true, bytes: bytes.length });
  }
  if ((m = path.match(/^admin\/candidatos\/(P-[A-Z0-9]{6})\/revocar$/))) {
    await db.batch([
      db.prepare("UPDATE emp_candidatos SET autorizacion='revocada', actualizado=? WHERE codigo=?").bind(NOW(), m[1]),
      db.prepare('UPDATE emp_permisos_cv SET revocado=? WHERE candidato=? AND revocado IS NULL').bind(NOW(), m[1]),
      db.prepare('DELETE FROM emp_cv WHERE codigo=?').bind(m[1]),
      db.prepare('INSERT INTO emp_auditoria(creado,actor,accion,detalle) VALUES(?,?,?,?)').bind(NOW(), 'admin', 'autorizacion_revocada', m[1]),
    ]);
    return json({ ok: true });
  }
  return err('NO_DISPONIBLE', 404);
}

let dirCache = null;
async function directorio(env, url) {
  if (dirCache) return dirCache;
  const res = env.ASSETS ? await env.ASSETS.fetch(new URL('/piloto/directorio.json', url)) : null;
  dirCache = res && res.ok ? await res.json() : [];
  return dirCache;
}

// ---------- Entrada ----------
export async function handle(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/piloto\/api\/?/, '');
  const db = env.EMPRESAS_DB;
  if (path === 'estado') {
    if (!db) return json({ empresas: false });
    const cfg = await config(db);
    return json({ empresas: true, compraConfigurada: env.PAQUETES_ACTIVOS==='1' && !!(await claveCV(env) && await esquemaPaquetes(db) && ((env.MP_ACCESS_TOKEN && env.MP_COLLECTOR_ID && env.MP_WEBHOOK_SECRET) || (transferencia(cfg) && env.TRANSFERENCIA_DESTINO_VERIFICADO===JSON.stringify(transferencia(cfg)))) ) });
  }
  if (!db) return err('NO_DISPONIBLE', 503);
  if (path === 'pagos/mercadopago/webhook') {
    try { return await webhookPago(req,env,db,codigo=>cvPaqueteDisponible(env,db,codigo)); }
    catch { return err('REINTENTAR',503); }
  }
  if (req.method === 'POST') {
    const origin = req.headers.get('Origin');
    if (!origin || origin !== url.origin) return err('ORIGEN', 403);
  }
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  try {
    if (path === 'empresa/ingresar' && req.method === 'POST') {
      if (!(await limitar(db, 'emp-ip:' + ip, 10, 15 * 60000))) return err('DEMASIADOS_INTENTOS', 429);
      const b = await leerJSON(req);
      const codigo = String(b.codigo || '').toUpperCase().replace(/\s/g, '');
      if (!COD_RE.test(codigo) || !COMERCIO_RE.test(b.comercio || '')) return err('CODIGO_INVALIDO', 401);
      const a = await db.prepare('SELECT * FROM emp_accesos WHERE codigo_hash=? AND revocado IS NULL').bind(await sha256Hex(codigo)).first();
      if (!a || a.comercio_id !== b.comercio) return err('CODIGO_INVALIDO', 401);
      const token = await crearSesion(db, 'empresa', a.id, EMP_TTL);
      await auditar(db, 'empresa:' + a.comercio_id, 'ingreso', a.id);
      return json({ comercio: { id: a.comercio_id, nombre: a.comercio_nombre } }, 200, { 'Set-Cookie': setCookie(CK_EMP, token, EMP_TTL / 1000) });
    }
    if (path === 'admin/ingresar' && req.method === 'POST') {
      if (!(await limitar(db, 'adm-ip:' + ip, 5, 15 * 60000))) return err('DEMASIADOS_INTENTOS', 429);
      const b = await leerJSON(req);
      const cfg = await config(db);
      const clave = String(b.clave || '');
      if (!cfg.admin_hash || clave.length < 32 || (await sha256Hex('admin:' + clave)) !== cfg.admin_hash) return err('CLAVE_INVALIDA', 401);
      const token = await crearSesion(db, 'admin', null, ADM_TTL);
      await auditar(db, 'admin', 'ingreso');
      return json({ ok: true }, 200, { 'Set-Cookie': setCookie(CK_ADM, token, ADM_TTL / 1000) });
    }
    if (path === 'salir' && req.method === 'POST') {
      for (const n of [CK_EMP, CK_ADM]) { const t = cookie(req, n); if (t) await db.prepare('DELETE FROM emp_sesiones WHERE token_hash=?').bind(await sha256Hex(t)).run(); }
      const res = json({ ok: true });
      res.headers.append('Set-Cookie', setCookie(CK_EMP, '', 0));
      res.headers.append('Set-Cookie', setCookie(CK_ADM, '', 0));
      return res;
    }
    if (path.startsWith('admin/')) {
      if (!(await sesion(req, db, 'admin'))) return err('SIN_SESION', 401);
      if(path==='admin/paquetes'||path.startsWith('admin/paquetes/'))return procesarPaquete(req,env,db,path,null);
      return await admin(env, db, req, url, path);
    }
    if (path.startsWith('empresa/')) {
      const ses = await sesion(req, db, 'empresa');
      if (!ses) return err('SIN_SESION', 401);
      if(path==='empresa/paquetes'||path.startsWith('empresa/paquetes/'))return procesarPaquete(req,env,db,path,ses.acceso.comercio_id);
      if (path === 'empresa/sesion') return json({ comercio: { id: ses.acceso.comercio_id, nombre: ses.acceso.comercio_nombre, paquetes: env.PAQUETES_ACTIVOS==='1' } });
      if (path === 'empresa/tarjetas' && req.method === 'GET') return await tarjetas(env, db, ses, url);
      let m;
      if ((m = path.match(/^empresa\/tarjetas\/([A-Z0-9-]{1,12})$/)) && req.method === 'GET') return await detalle(env, db, ses, m[1]);
      if ((m = path.match(/^empresa\/tarjetas\/([A-Z0-9-]{1,12})\/orden$/)) && req.method === 'POST') return err('USAR_PAQUETE',409);
      if ((m = path.match(/^empresa\/cv\/([A-Z0-9-]{1,12})$/)) && req.method === 'GET') return await descargarCV(env, db, ses, m[1]);
      if (path === 'empresa/ordenes' && req.method === 'GET') {
        const { results } = await db.prepare('SELECT id, candidato AS perfil, precio, estado, creada, actualizada FROM emp_ordenes WHERE comercio_id=? ORDER BY creada DESC LIMIT 100').bind(ses.acceso.comercio_id).all();
        return json({ ordenes: results });
      }
    }
    return err('NO_DISPONIBLE', 404);
  } catch (e) {
    return err(e?.message === 'GRANDE' ? 'PEDIDO_GRANDE' : 'ERROR_INTERNO', e?.message === 'GRANDE' ? 413 : 500);
  }
}
