// Utilitats compartides per les funcions de servidor de la web (/api/contacte i /api/savenergy/*). Sense dependències.

/** Llegeix el cos com a text tallant la lectura quan supera `maxBytes` (bytes reals, no caràcters). `null` = massa gran. */
export async function readBodyLimited(req: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

export const isJsonRequest = (h: Headers) => /^application\/json\s*(;|$)/i.test(h.get("content-type") ?? "");

/**
 * Rebutja les peticions que un navegador envia des d'un altre lloc web. Sense capçalera `Origin` (curl, servidors) no es
 * pot saber: es deixa passar i la protecció és la resta de controls (antibot, límit, esquema). No és cap autenticació.
 */
export function sameOrigin(h: Headers, extraHosts: string[] = []): boolean {
  if (h.get("sec-fetch-site") === "cross-site") return false;
  const origin = h.get("origin");
  if (!origin) return true;
  let host: string, hostname: string;
  try { const u = new URL(origin); host = u.host.toLowerCase(); hostname = u.hostname.toLowerCase(); } catch { return false; }
  const own = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim().toLowerCase();
  return (!!own && host === own) || extraHosts.includes(hostname);
}

/**
 * Límit de peticions per clau (IP) en MEMÒRIA del procés, amb finestra fixa.
 * LIMITACIONS en entorn serverless (Vercel): cada instància de la funció té el seu comptador i es perd en cada arrencada
 * en fred, de manera que el límit real és «límit × instàncies actives». És un primer fre sense infraestructura, no una
 * garantia: el límit ferm s'ha de posar a la vora (regla de Rate Limiting del Vercel Firewall per a /api/*) o amb un
 * magatzem compartit. Per al comparador, el límit autoritzat continua sent el del CRM.
 */
export function createRateLimiter(limit: number, windowMs: number, maxKeys = 5000) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string, now = Date.now()): { ok: boolean; retryAfter: number } => {
    const cur = hits.get(key);
    if (!cur || cur.reset <= now) {
      if (hits.size >= maxKeys) {
        for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
        // encara ple (atac amb moltes IP): es descarten les entrades més antigues
        for (const k of hits.keys()) { if (hits.size < maxKeys) break; hits.delete(k); }
      }
      hits.set(key, { n: 1, reset: now + windowMs });
      return { ok: true, retryAfter: 0 };
    }
    cur.n += 1;
    return cur.n <= limit ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.max(1, Math.ceil((cur.reset - now) / 1000)) };
  };
}
