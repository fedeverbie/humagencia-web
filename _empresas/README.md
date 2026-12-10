# Buscá personal cerca de tu comercio — compra de acceso a un CV individual

Ruta pública: `/piloto/` (ficha de cada comercio → sección «Buscá personal cerca de tu comercio»).
Administración: `/piloto/admin/` (solo Federico, con la clave de administración guardada en su Drive privado).
API: `functions/piloto/api/[[path]].js` → `_empresas/src/api.mjs`. Base D1 propia `humagencia-empresas`
(binding `EMPRESAS_DB`, id `067fcb17-905e-4f28-ba4c-8cd8e97186dd`). Esquema: `migrations/0001.sql` (ya aplicado).

## Flujo
1. Federico genera en el panel un código para un comercio del directorio (E-xxxxx) y se lo entrega por un canal privado.
   No se contacta a comercios desde el sistema.
2. El comercio abre su ficha, ingresa el código y busca por tarea y cercanía aproximada (distancia en línea recta
   entre la ubicación del comercio y el centro de la zona del candidato, en bandas de 3, 6 y 10 km).
3. Ve tarjetas con candado: código opaco (P-XXXXXX), oficio, tarea, zona aproximada y distancia aproximada.
   Nunca nombre, contacto, edad, domicilio ni archivo.
4. Elige una tarjeta, ve el precio que configuró Federico y crea una orden única (una activa por comercio y perfil).
   Sin precio, sin datos de transferencia, sin CV cargado o sin clave de cifrado no se crea orden.
5. Paga por transferencia. El acceso se habilita SOLO cuando Federico marca la orden «Acreditada» en el panel
   (debe escribir ACREDITADA para confirmar). Un comprobante no habilita nada.
6. Al acreditar, el servidor revalida la autorización del candidato y que el CV cifrado se pueda abrir. Si no,
   la orden pasa a «no habilitable» y el aviso indica devolver el dinero.
7. El comercio descarga el CV desde `/piloto/api/empresa/cv/P-XXXXXX`. Cada descarga revalida sesión, permiso,
   orden acreditada y autorización vigente. Respuesta `no-store`.

## Seguridad
- CV cifrados con AES-256-GCM (clave derivada por HKDF del secreto `CV_KEY`; dato adicional = código del perfil).
  El texto cifrado vive solo en D1 y nunca se sirve. La clave nunca sale del servidor.
- Sesiones con cookie HttpOnly, Secure, SameSite=Strict, Path=/piloto/. POST exige Origin exacto.
  Límite de intentos: 10 por IP cada 15 min (comercio), 5 (administración).
- Vistas previas de ramas sin `EMPRESAS_DB`: nunca tocan la base real.

## Perfiles cargados
Solo registros del «Registro de candidatos» posteriores al cambio del permiso opcional (17/11/2026, commit d98f8b6),
que incluye CV, contacto y zona aproximada, con «Autoriza compartir = SÍ», revisados uno por uno (zona, mayoría de
edad, CV válido, duplicados). La base guarda solo código, tarea, oficio, zona, fecha del permiso y referencia
interna al envío (para que Federico ubique el CV). Los 836 perfiles históricos NO se cargan.

## Pendientes que requieren a Federico (no se pueden resolver desde el código)
1. Secreto `CV_KEY` en Cloudflare → Workers y Pages → humagencia-web → Configuración → Variables y secretos →
   Agregar → tipo Secreto, nombre `CV_KEY`, valor: una frase larga de 32 caracteres o más que nadie más conozca.
   Producción. Sin él no se pueden cargar CV y nada queda a la venta.
2. Precio por CV y datos de transferencia en `/piloto/admin/`.
3. Cargar en el panel el CV original de cada perfil que quiera vender (se cifra al guardarlo).
4. Aviso por correo: el script «Autopista MAILER» hoy solo admite `send-login`. Para que los avisos lleguen a la
   casilla, agregar la acción `notify-admin` (abajo). Mientras tanto quedan en el panel con «correo: pendiente».

### Parche sugerido para «Autopista MAILER» (Apps Script, misma firma HMAC y AUTOPISTA_SECRET)
En `apmHandle_`, reemplazar la validación `p.action !== 'send-login'` por una que acepte también `notify-admin`, y
antes de validar `p.to`/`p.link` agregar:

```js
if (p.action === 'notify-admin') {
  if (typeof p.texto !== 'string' || p.texto.length > 600 || typeof p.tipo !== 'string') return {sent:false,error:'DATOS'};
  // mismo control de nonce, idempotencia (APM_IDEM_) y cuota que send-login
  MailApp.sendEmail({to:'consultorahumania@gmail.com', name:'HumagencIA',
    subject:'[HumagencIA] Compra de CV — ' + p.tipo.replace(/_/g,' '),
    body: p.texto + '\n\nRevisá el panel: https://humagencia.com.ar/piloto/admin/'});
  return {sent:true};
}
```
El destinatario queda fijo en el script: el servidor nunca elige a quién se envía. El texto no incluye CV ni datos del candidato.

### Paquete comercial de ARS 10.000

La rama agrega un paquete de uno a tres perfiles seleccionados al flujo autenticado de /piloto/. Las migraciones aditivas 0002_paquetes.sql y 0003_devoluciones.sql corresponden únicamente al binding EMPRESAS_DB. Las órdenes previas conservan su circuito. Cada orden nueva y cada acreditación aparecen en el panel administrativo. La conciliación de Mercado Pago se solicita desde Mis órdenes o desde administración y consulta la API de pagos con la referencia única de la orden. La vuelta del checkout no concede permisos.

Configuración de producción en Cloudflare → Workers & Pages → humagencia-web → Settings → Variables and Secrets → Production. MP_ACCESS_TOKEN es el secreto privado de la aplicación de Mercado Pago. MP_COLLECTOR_ID identifica al titular receptor verificado. Cargar titular, alias y/o CBU por el panel privado existente de empresas. Una vez verificada la cuenta bancaria receptora, TRANSFERENCIA_DESTINO_VERIFICADO debe contener el JSON exacto con claves titular, alias, cbu en ese orden (cadena vacía para el dato opcional ausente). CV_KEY sigue siendo el secreto existente para los archivos cifrados. Nunca guardar valores de producción en Git.

Mantener PAQUETES_ACTIVOS ausente hasta verificar la ruta de Pages Functions, los bindings y la migración, el titular de cada medio de cobro, los permisos por comercio y la entrega de los seleccionados en un entorno aislado con credenciales de prueba. Solo tras completar la validación se puede establecer en 1. Para transferencias el administrador concilia un movimiento real en la cuenta y registra su referencia bancaria única. La ruta de descarga revisa nuevamente el comercio y la autorización del candidato.

En Mercado Pago Developers → aplicación de Checkout Pro utilizada por el titular → Webhooks, suscribir el evento de pagos (payment) a https://humagencia-web.pages.dev/piloto/api/pagos/mercadopago/webhook . Guardar la firma secreta de ese ambiente en MP_WEBHOOK_SECRET en el proyecto Pages (secreto de servidor). Para pruebas, usar endpoint, aplicación y secretos de prueba aislados. Validar primero la recepción del evento firmado en ese ambiente. La integración reconsulta /v1/payments/{id}. En producción solo acredita pagos reales aprobados y acreditados, íntegros, en ARS, correspondientes al comercio, referencia y receptor configurados. Los reintentos de la misma acreditación conservan un único aviso en el panel. Mis órdenes y administración permiten consultar al proveedor como respaldo.

Pausar nuevas ventas conserva las descargas ya acreditadas mientras sigan vigentes el acceso del comercio y la autorización. Si al acreditar falta autorización o el archivo no está disponible, se registra la referencia del cobro y un único aviso de devolución pendiente en el panel. El reintegro debe resolverse por el canal de pago original.
