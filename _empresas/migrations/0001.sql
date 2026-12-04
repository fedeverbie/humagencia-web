-- HumagencIA — compra de acceso a CV individual («Buscá personal cerca de tu comercio»).
-- Base propia: humagencia-empresas (binding EMPRESAS_DB). No reutiliza Autopista ni Score.
-- No guarda nombres, teléfonos, correos ni domicilios de candidatos.
CREATE TABLE IF NOT EXISTS emp_config (clave TEXT PRIMARY KEY, valor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS emp_accesos (
  id TEXT PRIMARY KEY, comercio_id TEXT NOT NULL, comercio_nombre TEXT NOT NULL, localidad TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL, codigo_hash TEXT NOT NULL UNIQUE, creado TEXT NOT NULL, revocado TEXT);
CREATE INDEX IF NOT EXISTS emp_accesos_comercio ON emp_accesos(comercio_id);
CREATE TABLE IF NOT EXISTS emp_sesiones (
  token_hash TEXT PRIMARY KEY, tipo TEXT NOT NULL CHECK (tipo IN ('empresa','admin')), acceso_id TEXT, creado TEXT NOT NULL, vence INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS emp_limites (clave TEXT PRIMARY KEY, n INTEGER NOT NULL, desde INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS emp_candidatos (
  codigo TEXT PRIMARY KEY, tarea TEXT NOT NULL, oficio TEXT NOT NULL, zona TEXT NOT NULL, localidad TEXT NOT NULL,
  lat REAL, lng REAL,
  autorizacion TEXT NOT NULL CHECK (autorizacion IN ('vigente','revocada','pendiente')),
  autorizacion_fecha TEXT NOT NULL, autorizacion_texto TEXT NOT NULL,
  ref_envio TEXT NOT NULL UNIQUE, ref_fila INTEGER, cargado TEXT NOT NULL, actualizado TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS emp_cv (
  codigo TEXT PRIMARY KEY REFERENCES emp_candidatos(codigo), iv BLOB NOT NULL, datos BLOB NOT NULL,
  tipo TEXT NOT NULL, extension TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, cargado TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS emp_ordenes (
  id TEXT PRIMARY KEY, acceso_id TEXT NOT NULL, comercio_id TEXT NOT NULL, candidato TEXT NOT NULL REFERENCES emp_candidatos(codigo),
  precio INTEGER NOT NULL, moneda TEXT NOT NULL DEFAULT 'ARS', medio TEXT NOT NULL DEFAULT 'transferencia',
  estado TEXT NOT NULL CHECK (estado IN ('pendiente','acreditada','rechazada','no_habilitable')),
  creada TEXT NOT NULL, actualizada TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '');
-- Una sola orden activa (pendiente o acreditada) por comercio y perfil: evita duplicados y doble cobro.
CREATE UNIQUE INDEX IF NOT EXISTS emp_ordenes_unica ON emp_ordenes(comercio_id, candidato) WHERE estado IN ('pendiente','acreditada');
CREATE TABLE IF NOT EXISTS emp_permisos_cv (
  comercio_id TEXT NOT NULL, candidato TEXT NOT NULL, orden_id TEXT NOT NULL UNIQUE, otorgado TEXT NOT NULL, revocado TEXT,
  PRIMARY KEY (comercio_id, candidato));
CREATE TABLE IF NOT EXISTS emp_avisos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT NOT NULL, tipo TEXT NOT NULL, texto TEXT NOT NULL,
  correo TEXT NOT NULL DEFAULT 'pendiente');
CREATE TABLE IF NOT EXISTS emp_auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT NOT NULL, actor TEXT NOT NULL, accion TEXT NOT NULL, detalle TEXT NOT NULL DEFAULT '');
