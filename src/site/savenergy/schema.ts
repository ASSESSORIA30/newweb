// SavEnergy IA · esquema per operació de /api/savenergy/[op] (auditoria M2). Mòdul pur, sense dependències.
//  · Petició: només es reenvien al CRM les claus conegudes de cada operació, amb tipus i longituds comprovats
//    (els mateixos límits que l'esquema del CRM). Qualsevol altra clau es descarta abans de signar.
//  · Resposta: al navegador només hi arriben els camps que la web fa servir; res del CRM es retorna tal qual.
export const OPS = ["session", "analyse", "status", "confirm", "lead", "visit"] as const;
export type Op = (typeof OPS)[number];
export const isOp = (v: string): v is Op => (OPS as readonly string[]).includes(v);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, min = 0): v is string => typeof v === "string" && v.length >= min && v.length <= max;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ACCESS = /^[A-Za-z0-9_-]{40,64}$/;
const MIMES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const FIELD_KEY = /^[A-Za-z][A-Za-z0-9.]{0,30}$/;

function sessionIds(d: Obj): { session: string; access: string } | null {
  return typeof d.session === "string" && UUID.test(d.session) && typeof d.access === "string" && ACCESS.test(d.access) ? { session: d.session, access: d.access } : null;
}

/** Cos permès de cada operació, o `null` si no és vàlid. A `session` es conserva `turnstileToken` (el consumeix la ruta). */
export function cleanRequest(op: Op, d: unknown): Obj | null {
  if (!isObj(d)) return null;
  if (op === "visit") return {};
  if (op === "session") {
    const c = d.consents;
    if ((d.locale !== "ca" && d.locale !== "es") || !str(d.consentVersion, 40, 1) || !isObj(c) || c.privacitat_servei !== true || c.factura_temporal !== true) return null;
    if (c.sips_titular !== undefined && typeof c.sips_titular !== "boolean") return null;
    if (!str(d.mime, 40) || !MIMES.includes(d.mime) || !Number.isInteger(d.bytes) || (d.bytes as number) <= 0) return null;
    const out: Obj = { locale: d.locale, consentVersion: d.consentVersion, consents: { privacitat_servei: true, factura_temporal: true, ...(c.sips_titular !== undefined ? { sips_titular: c.sips_titular } : {}) }, mime: d.mime, bytes: d.bytes, turnstileToken: d.turnstileToken };
    for (const [k, max] of [["ref", 40], ["gclid", 200], ["fbclid", 200], ["website", 200]] as const) {
      if (d[k] === undefined) continue;
      if (!str(d[k], max)) return null;
      out[k] = d[k];
    }
    if (d.startedAt !== undefined) { if (!Number.isInteger(d.startedAt)) return null; out.startedAt = d.startedAt; }
    if (d.utm !== undefined) {
      if (!isObj(d.utm)) return null;
      const utm: Obj = {};
      for (const k of ["source", "medium", "campaign", "content", "term"]) {
        if (d.utm[k] === undefined || d.utm[k] === null) continue;
        if (!str(d.utm[k], 120)) return null;
        utm[k] = d.utm[k];
      }
      out.utm = utm;
    }
    return out;
  }
  const ids = sessionIds(d);
  if (!ids) return null;
  if (op === "analyse" || op === "status") return ids;
  if (op === "confirm") {
    if (!isObj(d.values)) return null;
    const entries = Object.entries(d.values);
    if (entries.length > 60) return null;
    for (const [k, v] of entries) if (!FIELD_KEY.test(k) || !(v === null || num(v) || str(v, 12))) return null;
    return { ...ids, values: Object.fromEntries(entries) };
  }
  // lead
  if (typeof d.idempotencyKey !== "string" || !UUID.test(d.idempotencyKey) || !str(d.name, 120) || d.name.trim().length < 2) return null;
  const out: Obj = { ...ids, idempotencyKey: d.idempotencyKey, name: d.name };
  for (const [k, max] of [["phone", 30], ["email", 160], ["website", 200]] as const) {
    if (d[k] === undefined) continue;
    if (!str(d[k], max)) return null;
    out[k] = d[k];
  }
  if (d.acceptCommercial !== undefined) { if (typeof d.acceptCommercial !== "boolean") return null; out.acceptCommercial = d.acceptCommercial; }
  return out;
}

/* ------------------------------------------------------------------ resposta */

const text = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : null);
const numOrNull = (v: unknown) => (num(v) ? v : null);
const texts = (v: unknown, max = 60, len = 400) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map((x) => x.slice(0, len)) : []);
const cost = (v: unknown) => (isObj(v) && num(v.annualCost) && num(v.monthlyCost) ? { annualCost: v.annualCost, monthlyCost: v.monthlyCost } : null);

function cleanOutcome(o: unknown): Obj | null {
  if (!isObj(o)) return null;
  const hypotheses = texts(o.hypotheses);
  const current = cost(o.current);
  if (o.kind === "resultat" && current) {
    const alternatives = (Array.isArray(o.alternatives) ? o.alternatives : []).slice(0, 12).flatMap((a) =>
      isObj(a) && num(a.annualCost) && num(a.monthlyCost) && num(a.saving) && num(a.savingMonthly) && num(a.savingPct)
        ? [{ rank: numOrNull(a.rank) ?? 0, label: text(a.label, 200) ?? "", product: text(a.product, 200), contractType: text(a.contractType, 80) ?? "", permanence: text(a.permanence, 200) ?? "", priceGuaranteeMonths: numOrNull(a.priceGuaranteeMonths), conditions: texts(a.conditions, 20), annualCost: a.annualCost, monthlyCost: a.monthlyCost, saving: a.saving, savingMonthly: a.savingMonthly, savingPct: a.savingPct, validTo: text(a.validTo, 40) }]
        : [],
    );
    // B1 · un «resultat» sense cap oferta vàlida no es pot pintar: es deriva a un assessor en lloc de fer caure la pàgina
    if (!alternatives.length) return { kind: "assessor", reason: "sense_tarifes", detail: null, current, hypotheses };
    return {
      kind: "resultat", asOf: text(o.asOf, 40) ?? "", current, alternatives, hypotheses,
      supplierDisplay: o.supplierDisplay === "nom" ? "nom" : "anonim", basis: o.basis === "anualitzat" ? "anualitzat" : "anual",
      stale: isObj(o.stale) ? { periodTo: text(o.stale.periodTo, 40) } : null,
      variable: o.variable === true,
      consumption: isObj(o.consumption) && typeof o.consumption.kind === "string" ? { kind: o.consumption.kind.slice(0, 40), from: text(o.consumption.from, 40), to: text(o.consumption.to, 40) } : null,
    };
  }
  if (o.kind === "assessor" || o.kind === "resultat") return { kind: "assessor", reason: o.kind === "assessor" ? (text(o.reason, 80) ?? "error_lectura") : "sense_tarifes", detail: text(o.detail, 400), current, hypotheses };
  return null;
}

function cleanState(o: Obj): Obj {
  const fields = (Array.isArray(o.fields) ? o.fields : []).slice(0, 80).flatMap((f) =>
    isObj(f) && typeof f.key === "string" && FIELD_KEY.test(f.key) && typeof f.status === "string"
      ? [{ key: f.key, value: num(f.value) || typeof f.value === "string" ? (typeof f.value === "string" ? f.value.slice(0, 80) : f.value) : null, unit: text(f.unit, 20), status: f.status.slice(0, 20) }]
      : [],
  );
  const keys = (v: unknown) => texts(v, 80, 40);
  const periods = isObj(o.periods) && num(o.periods.energy) && num(o.periods.power) ? { energy: o.periods.energy, power: o.periods.power } : undefined;
  const sips = isObj(o.sips) && typeof o.sips.status === "string"
    ? { status: o.sips.status.slice(0, 40), annualKwh: numOrNull(o.sips.annualKwh), periods: Array.isArray(o.sips.periods) ? o.sips.periods.filter(num).slice(0, 6) : null, from: text(o.sips.from, 40), to: text(o.sips.to, 40) }
    : null;
  return {
    status: text(o.status, 40) ?? "", expiresAt: text(o.expiresAt, 40), readStatus: text(o.readStatus, 40), cupsMasked: text(o.cupsMasked, 40),
    fields, missing: keys(o.missing), missingPrices: keys(o.missingPrices), toConfirm: keys(o.toConfirm),
    energy: o.energy === "gas" ? "gas" : "luz", ...(periods ? { periods } : {}),
    notice: o.notice === "periode_curt" || o.notice === "factura_antiga" ? o.notice : null,
    sips, outcome: cleanOutcome(o.outcome), contactRequested: o.contactRequested === true,
  };
}

const ERROR_CODE = /^[a-z0-9_]{1,60}$/;
/**
 * Resposta que veu el navegador. Errors: només `{ error: codi }` (un missatge lliure del CRM es converteix en
 * «error_intern»). Èxits: només els camps coneguts de cada operació; `null` si el CRM no ha retornat la forma esperada.
 */
export function cleanResponse(op: Op, ok: boolean, out: unknown, allowHttpUpload = false): Obj | null {
  if (!ok) return { error: isObj(out) && typeof out.error === "string" && ERROR_CODE.test(out.error) ? out.error : "error_intern" };
  if (!isObj(out)) return null;
  if (op === "visit") return { ok: true, sips: out.sips === true };
  if (op === "lead") return { ok: true, ...(typeof out.reference === "string" ? { reference: out.reference.slice(0, 80) } : {}), ...(out.duplicate === true ? { duplicate: true } : {}) };
  if (op === "session") {
    const up = out.upload;
    if (!sessionIds(out) || !isObj(up) || typeof up.url !== "string" || up.url.length > 2000 || !isObj(up.headers)) return null;
    // la pujada va directa a l'emmagatzematge: només HTTPS (http://localhost només en proves locals)
    if (!/^https:\/\//.test(up.url) && !(allowHttpUpload && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(up.url))) return null;
    const headers = Object.fromEntries(Object.entries(up.headers).filter((e): e is [string, string] => typeof e[1] === "string" && /^[A-Za-z0-9-]{1,40}$/.test(e[0]) && e[1].length <= 600).slice(0, 8));
    return { session: out.session, access: out.access, expiresAt: text(out.expiresAt, 40) ?? "", maxBytes: numOrNull(out.maxBytes) ?? 0, upload: { url: up.url, method: up.method === "POST" ? "POST" : "PUT", headers } };
  }
  return cleanState(out);
}
