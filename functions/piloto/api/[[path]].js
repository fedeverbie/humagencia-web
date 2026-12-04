// Pages Function: API de «Buscá personal cerca de tu comercio» bajo /piloto/api/*.
// La lógica vive en _empresas/src/api.mjs. Base propia EMPRESAS_DB (humagencia-empresas).
// Secreto requerido para el cifrado de CV: CV_KEY (Cloudflare → Pages → humagencia-web → Configuración → Variables y secretos).
import { handle } from '../../../_empresas/src/api.mjs';

export async function onRequest({ request, env }) {
  return handle(request, env);
}
