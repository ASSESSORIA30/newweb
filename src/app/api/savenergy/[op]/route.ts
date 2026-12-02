import { clientIp, CRM_TIMEOUT_MS, MAX_BODY, RATE_LIMITS, RATE_WINDOW_MS, savenergyConfig, sign, checkTurnstile, turnstileHosts } from "@/site/savenergy/server";
import { cleanRequest, cleanResponse, isOp, OPS, type Op } from "@/site/savenergy/schema";
import { createRateLimiter, isJsonRequest, readBodyLimited, sameOrigin } from "@/site/server/http";

// Turnstile (màx. 8 s) + CRM (màx. 20 s) = 28 s: la funció sempre té temps de respondre «servei_no_disponible» (B4).
export const maxDuration = 30;

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(data, { status, headers: { "cache-control": "no-store", ...extra } });

// Primer fre per IP i operació, en memòria de la instància (limitacions a site/server/http.ts). `visit` no té antibot
// (un repte de Turnstile en obrir el panell, abans de cap acció del visitant, no és viable): el seu control és aquest
// límit, la comprovació d'origen i el límit del CRM, que continua sent l'autoritzat.
const limiters = Object.fromEntries(OPS.map((op) => [op, createRateLimiter(RATE_LIMITS[op], RATE_WINDOW_MS)])) as Record<Op, ReturnType<typeof createRateLimiter>>;

/**
 * Únic punt d'entrada del comparador SavEnergy IA. Pàgines estàtiques a part, aquesta és l'única funció de servidor
 * del comparador: valida l'esquema de l'operació, (a l'obertura) comprova Turnstile, signa i reenvia al CRM només el
 * cos permès, i retorna només els camps públics de la resposta. No desa res.
 */
export async function POST(req: Request, ctx: { params: Promise<{ op: string }> }) {
  const { op } = await ctx.params;
  if (!isOp(op)) return json({ error: "no_trobat" }, 404);
  const cfg = savenergyConfig();
  if (!cfg.ready) return json({ error: "servei_no_disponible" }, 503);
  if (!sameOrigin(req.headers, turnstileHosts(null))) return json({ error: "origen_no_admes" }, 403);
  if (!isJsonRequest(req.headers)) return json({ error: "tipus_no_admes" }, 415);
  const ip = clientIp(req.headers);
  const lim = limiters[op](ip);
  if (!lim.ok) return json({ error: "limit_ip" }, 429, { "retry-after": String(lim.retryAfter) });
  const raw = await readBodyLimited(req, MAX_BODY);
  if (raw === null) return json({ error: "peticio_massa_gran" }, 413);
  let parsed: unknown;
  try { parsed = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "peticio_no_valida" }, 400); }
  const data = cleanRequest(op, parsed);
  if (!data) return json({ error: "peticio_no_valida" }, 400);
  if (op === "session") {
    const why = await checkTurnstile(cfg.turnstile, data.turnstileToken, ip, fetch, turnstileHosts(req.headers.get("x-forwarded-host") ?? req.headers.get("host")));
    // només el codi del motiu (mai el testimoni, la clau ni la IP); la resposta al navegador continua sent neutra
    if (why) { console.warn(`[savenergy] turnstile_rebutjat motiu=${why}`); return json({ error: "verificacio_antibot" }, 403); }
    delete data.turnstileToken;
    data.turnstile = "verificat";
  }
  const body = JSON.stringify(data);
  const path = `/api/public/savenergy/${op}`;
  try {
    const r = await fetch(`${cfg.crm}${path}`, {
      method: "POST", body, cache: "no-store", signal: AbortSignal.timeout(CRM_TIMEOUT_MS),
      headers: { "content-type": "application/json", ...(cfg.bypass ? { "x-vercel-protection-bypass": cfg.bypass } : {}), ...sign(cfg.secret, "POST", path, body, ip) },
    });
    const out = cleanResponse(op, r.ok, await r.json().catch(() => null), !process.env.VERCEL);
    if (!out) { console.warn(`[savenergy] resposta_inesperada op=${op}`); return json({ error: "servei_no_disponible" }, 502); }
    return json(out, r.ok ? 200 : r.status >= 400 && r.status <= 599 ? r.status : 502);
  } catch {
    console.warn("[savenergy] crm_no_disponible");
    return json({ error: "servei_no_disponible" }, 503);
  }
}
