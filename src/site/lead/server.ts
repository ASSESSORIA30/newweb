import "server-only";
/**
 * Formularis clàssics (contacte, trucada, col·laboradors) · únic camí cap a Formspree, només des del servidor.
 *  · El navegador parla amb /api/contacte: ja no coneix l'adreça de Formspree ni hi pot enviar camps arbitraris.
 *  · Ordre dels controls: origen i tipus de contingut → límit per IP → mida → esquema estricte → parany →
 *    Turnstile → reenviament a Formspree amb el cos construït aquí (payload.ts).
 *  · No es registren dades personals: els logs només porten codis.
 */
import { createHash } from "node:crypto";
import { getDictionary } from "../i18n/config";
import { checkTurnstile, clientIp, turnstileHosts } from "../savenergy/server";
import { createRateLimiter, isJsonRequest, readBodyLimited, sameOrigin } from "../server/http";
import { buildFormspreePayload } from "./payload";
import { MAX_CONTACTE_BODY, parseContacte } from "./schema";

export const CONTACTE_TURNSTILE_ACTION = "contacte";
/** 8 enviaments per IP cada 10 minuts i instància (vegeu les limitacions a server/http.ts). */
export const CONTACTE_LIMIT = { max: 8, windowMs: 10 * 60_000 };

type Env = Record<string, string | undefined>;

/**
 * Configuració (variables NOMÉS de servidor):
 *  · FORMSPREE_ENDPOINT   obligatòria. `https://formspree.io/f/<id>`. Si falta o no és vàlida, /api/contacte respon 503
 *                         i cap formulari s'envia (no hi ha cap adreça per defecte al codi).
 *  · CONTACTE_ANTIBOT     `turnstile` (per defecte) o `off`. Amb `turnstile` calen TURNSTILE_SECRET_KEY al servidor i
 *                         NEXT_PUBLIC_TURNSTILE_SITE_KEY al navegador; si falta la clau secreta la ruta respon 503
 *                         (mai s'omet la verificació en silenci). `off` és una decisió explícita: s'envia sense antibot
 *                         (queden el límit per IP, l'esquema i el parany) i cada enviament ho anota al registre.
 *  · TURNSTILE_VERIFY_URL només per a proves locals (fora de Vercel).
 */
export function contacteConfig(env: Env = process.env) {
  const endpoint = (env.FORMSPREE_ENDPOINT ?? "").trim();
  const okEndpoint = /^https:\/\/formspree\.io\/f\/[A-Za-z0-9]{4,40}$/.test(endpoint) || (!env.VERCEL && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[\w/-]*$/.test(endpoint));
  const antibot: "turnstile" | "off" = (env.CONTACTE_ANTIBOT ?? "").trim().toLowerCase() === "off" ? "off" : "turnstile";
  const turnstile = (env.TURNSTILE_SECRET_KEY ?? "").trim();
  const missing = [okEndpoint ? null : "FORMSPREE_ENDPOINT", antibot === "turnstile" && !turnstile ? "TURNSTILE_SECRET_KEY" : null].filter((x): x is string => !!x);
  return { endpoint, antibot, turnstile, missing, ready: missing.length === 0 };
}

const versions = new Map<string, string>();
/**
 * Versió del text de consentiment que el visitant ha vist: empremta SHA-256 (12 caràcters) dels textos de les caselles
 * de privacitat i comercial i de la informació bàsica, en la seva llengua. Canvia sola quan canvia qualsevol d'aquests
 * textos; el text exacte de cada versió es recupera de l'historial de git (src/site/i18n).
 */
export function consentVersion(locale: "ca" | "es"): string {
  let v = versions.get(locale);
  if (!v) {
    const c = getDictionary(locale).consent;
    v = `${locale}-${createHash("sha256").update([c.privacy, c.privacyLink, c.marketing, c.info].join("\n")).digest("hex").slice(0, 12)}`;
    versions.set(locale, v);
  }
  return v;
}

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(data, { status, headers: { "cache-control": "no-store", ...extra } });
const defaultLimiter = createRateLimiter(CONTACTE_LIMIT.max, CONTACTE_LIMIT.windowMs);

export type ContacteDeps = { env?: Env; fetch?: typeof fetch; limiter?: ReturnType<typeof createRateLimiter>; now?: () => number };

export async function handleContacte(req: Request, deps: ContacteDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env, f = deps.fetch ?? fetch, limiter = deps.limiter ?? defaultLimiter, now = (deps.now ?? Date.now)();
  if (!sameOrigin(req.headers, turnstileHosts(null))) return json({ error: "origen_no_admes" }, 403);
  if (!isJsonRequest(req.headers)) return json({ error: "tipus_no_admes" }, 415);
  const ip = clientIp(req.headers);
  const lim = limiter(ip, now);
  if (!lim.ok) return json({ error: "massa_peticions" }, 429, { "retry-after": String(lim.retryAfter) });
  const cfg = contacteConfig(env);
  if (!cfg.ready) {
    // només el NOM de les variables que falten (mai cap valor)
    console.error(`[contacte] configuracio_incompleta falta=${cfg.missing.join("+")}`);
    return json({ error: "servei_no_disponible" }, 503);
  }
  const raw = await readBodyLimited(req, MAX_CONTACTE_BODY);
  if (raw === null) return json({ error: "peticio_massa_gran" }, 413);
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return json({ error: "peticio_no_valida" }, 400); }
  const p = parseContacte(data, new Date(now));
  if (!p.ok) return json({ error: "dades_no_valides", field: p.field }, 400);
  const { lead, honeypot, turnstileToken } = p.value;
  // Parany: un robot que l'omple rep una resposta d'èxit, però no s'envia res.
  if (honeypot) { console.warn("[contacte] parany_omplert"); return json({ ok: true }); }
  if (cfg.antibot === "turnstile") {
    const why = await checkTurnstile(cfg.turnstile, turnstileToken, ip, f, turnstileHosts(req.headers.get("x-forwarded-host") ?? req.headers.get("host")), now, CONTACTE_TURNSTILE_ACTION);
    if (why) { console.warn(`[contacte] turnstile_rebutjat motiu=${why}`); return json({ error: "verificacio_antibot" }, 403); }
  } else {
    console.warn("[contacte] antibot_desactivat (CONTACTE_ANTIBOT=off)");
  }
  lead.consent.version = consentVersion(lead.locale);
  const payload = buildFormspreePayload(lead);
  try {
    const r = await f(cfg.endpoint, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(12_000),
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) return json({ ok: true });
    console.warn(`[contacte] formspree_rebutja estat=${r.status}`);
    // 4xx: Formspree ha refusat el contingut (validació, correu brossa, formulari desactivat). 5xx: tornar-ho a provar.
    return json({ error: r.status >= 500 ? "enviament_fallit" : "enviament_rebutjat" }, r.status >= 500 ? 502 : 422);
  } catch {
    console.warn("[contacte] formspree_no_respon");
    return json({ error: "enviament_fallit" }, 502);
  }
}
