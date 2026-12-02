// Esquema estricte de la petició a /api/contacte. Mòdul pur (sense dependències): validació a mà per no afegir
// cap paquet. Tot el que no és a l'esquema es rebutja; cap valor del navegador arriba a Formspree sense passar per aquí.
import type { Attribution } from "./tracking";
import type { Lead, LeadContact, LeadKind } from "./types";

export const MAX_CONTACTE_BODY = 16 * 1024;
export const MAX_MESSAGE = 3000;
/** Codi de col·laborador: la mateixa forma que accepta la captura al navegador (tracking.ts). Qui decideix l'atribució és el CRM. */
export const REF_FORMAT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/;

const KINDS: readonly LeadKind[] = ["contact", "business", "collaborator", "callback", "study"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^(\+34)?[6789]\d{8}$/;
const PAGE = /^\/[A-Za-z0-9/_-]{0,120}$/;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
// Amplada zero (inclòs el «word joiner» que la web posa a la ela geminada): s'elimina, com fa el lector del CRM.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]+/g;
const CONTROL = /[\u0000-\u001F\u007F\u0085\u2028\u2029]+/g;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Obj, allowed: readonly string[]) => Object.keys(o).every((k) => allowed.includes(k));
/** Text d'una sola línia: sense salts ni caràcters de control (no pot obrir cap línia nova al correu). */
const line = (v: unknown, max: number): string | null | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > max * 2) return null;
  // «l·l» torna a la forma normal: la web hi afegeix espais fins només per a la pantalla (i18n/config.ts)
  const s = v.replace(INVISIBLE, "").replace(/\u200A?·\u200A?/g, "·").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? null : s;
};

export type ContacteRequest = { lead: Lead; honeypot: string; turnstileToken?: string };
export type ParseResult = { ok: true; value: ContacteRequest } | { ok: false; field: string };

function parseAttribution(v: unknown): Attribution | null | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) return null;
  // només el que s'envia (UTM i codi de col·laborador); la resta de l'atribució del navegador es descarta
  const a: Attribution = { landing: "", referrer: "", at: "" };
  for (const k of UTM_KEYS) {
    const s = line(v[k], 120);
    if (s === null) return null;
    if (s) a[k] = s;
  }
  if (v.ref !== undefined && v.ref !== null) {
    if (typeof v.ref !== "string") return null;
    const ref = v.ref.normalize("NFKC").trim();
    if (!REF_FORMAT.test(ref)) return null;
    a.ref = ref;
  }
  return a;
}

/** Valida i normalitza el cos de /api/contacte. `now` és l'hora del servidor: la del consentiment no es confia al navegador. */
export function parseContacte(raw: unknown, now: Date = new Date()): ParseResult {
  const bad = (field: string): ParseResult => ({ ok: false, field });
  if (!isObj(raw) || !onlyKeys(raw, ["lead", "website", "turnstileToken"])) return bad("cos");
  const honeypot = raw.website === undefined ? "" : raw.website;
  if (typeof honeypot !== "string" || honeypot.length > 200) return bad("website");
  const token = raw.turnstileToken;
  if (token !== undefined && (typeof token !== "string" || token.length > 4096)) return bad("turnstileToken");

  const l = raw.lead;
  if (!isObj(l) || !onlyKeys(l, ["kind", "locale", "contact", "details", "clientType", "consent", "attribution", "page"])) return bad("lead");
  if (typeof l.kind !== "string" || !(KINDS as readonly string[]).includes(l.kind)) return bad("kind");
  if (l.locale !== "ca" && l.locale !== "es") return bad("locale");
  if (l.clientType !== undefined && l.clientType !== "particular" && l.clientType !== "empresa") return bad("clientType");

  const c = l.contact;
  if (!isObj(c) || !onlyKeys(c, ["name", "phone", "email", "company", "service", "city", "message"])) return bad("contact");
  const name = line(c.name, 120);
  if (!name || name.length < 2) return bad("name");
  const phoneRaw = line(c.phone, 30);
  const phone = phoneRaw ? phoneRaw.replace(/[\s.-]/g, "") : phoneRaw;
  if (phone === null || (phone && !PHONE.test(phone))) return bad("phone");
  const emailRaw = line(c.email, 160);
  const email = emailRaw ? emailRaw.toLowerCase() : emailRaw;
  if (email === null || (email && !EMAIL.test(email))) return bad("email");
  if (!phone && !email) return bad("contacte");
  const company = line(c.company, 160), service = line(c.service, 120), city = line(c.city, 120);
  if (company === null) return bad("company");
  if (service === null) return bad("service");
  if (city === null) return bad("city");
  if (c.message !== undefined && c.message !== null && (typeof c.message !== "string" || c.message.length > MAX_MESSAGE)) return bad("message");
  const contact: LeadContact = { name };
  if (phone) contact.phone = phone;
  if (email) contact.email = email;
  if (company) contact.company = company;
  if (service) contact.service = service;
  if (city) contact.city = city;
  if (typeof c.message === "string" && c.message.trim()) contact.message = c.message;

  const details: [string, string][] = [];
  if (l.details !== undefined) {
    if (!Array.isArray(l.details) || l.details.length > 6) return bad("details");
    for (const d of l.details) {
      if (!Array.isArray(d) || d.length !== 2) return bad("details");
      const k = line(d[0], 80), v = line(d[1], 200);
      if (!k || v === null || v === undefined) return bad("details");
      details.push([k, v]);
    }
  }

  const consent = l.consent;
  if (!isObj(consent) || !onlyKeys(consent, ["privacy", "marketing", "at", "text"])) return bad("consent");
  if (consent.privacy !== true) return bad("privacy"); // sense consentiment de privacitat no hi ha enviament
  if (consent.marketing !== undefined && typeof consent.marketing !== "boolean") return bad("marketing");

  const attribution: Lead["attribution"] = {};
  if (l.attribution !== undefined) {
    if (!isObj(l.attribution)) return bad("attribution");
    const first = parseAttribution(l.attribution.first), last = parseAttribution(l.attribution.last);
    if (first === null || last === null) return bad("attribution");
    if (first) attribution.first = first;
    if (last) attribution.last = last;
  }
  const page = l.page === undefined ? "/" : l.page;
  if (typeof page !== "string" || !PAGE.test(page)) return bad("page");

  return {
    ok: true,
    value: {
      honeypot,
      turnstileToken: token as string | undefined,
      lead: {
        kind: l.kind as LeadKind, locale: l.locale, contact, details, clientType: l.clientType as Lead["clientType"],
        consent: { privacy: true, marketing: consent.marketing === true, at: now.toISOString(), text: "" },
        attribution, page,
      },
    },
  };
}
