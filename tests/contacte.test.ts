import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFormspreePayload, neutralizeMessage } from "@/site/lead/payload";
import { parseContacte } from "@/site/lead/schema";
import { consentVersion, contacteConfig, handleContacte } from "@/site/lead/server";
import { createRateLimiter, sameOrigin } from "@/site/server/http";
import { getDictionary } from "@/site/i18n/config";
import { asEmail, crmAliases, parseFormBody } from "./lector-crm.copia";

const ZW = String.fromCharCode(0x200b);
const good = () => ({
  lead: {
    kind: "contact", locale: "ca", page: "/", details: [],
    contact: { name: "Maria Prova", phone: "612345678", message: "Vull revisar la llum." },
    consent: { privacy: true, marketing: false, at: "2026-12-02T10:00:00.000Z", text: "x" },
    attribution: { last: { utm_source: "google", ref: "C34", landing: "/", referrer: "", at: "x" } },
  },
  website: "",
});
type Body = ReturnType<typeof good> & Record<string, unknown>;
const edit = (f: (b: Body) => void) => { const b = good() as Body; f(b); return b; };

/* ------------------------------------------------------------------ esquema */

test("esquema: accepta un lead vàlid i fixa l'hora del consentiment al servidor", () => {
  const p = parseContacte(good(), new Date("2026-12-02T12:00:00Z"));
  assert.ok(p.ok);
  assert.equal(p.value.lead.consent.at, "2026-12-02T12:00:00.000Z");
  assert.equal(p.value.lead.attribution.last?.ref, "C34");
  assert.equal(p.value.lead.contact.phone, "612345678");
});

test("esquema: rebutja camps desconeguts, tipus erronis i longituds excessives", () => {
  const cases: [string, unknown][] = [
    ["cos", null], ["cos", []], ["cos", "text"],
    ["cos", edit((b) => { b.extra = 1; })],
    ["lead", edit((b) => { (b.lead as Record<string, unknown>).codi_collaborador = "C1"; })],
    ["contact", edit((b) => { (b.lead.contact as Record<string, unknown>).cups = "ES00"; })],
    ["kind", edit((b) => { b.lead.kind = "admin"; })],
    ["locale", edit((b) => { b.lead.locale = "fr"; })],
    ["name", edit((b) => { b.lead.contact.name = ""; })],
    ["name", edit((b) => { b.lead.contact.name = "x".repeat(121); })],
    ["phone", edit((b) => { b.lead.contact.phone = "12345"; })],
    ["email", edit((b) => { (b.lead.contact as Record<string, unknown>).email = "no-es-un-correu"; })],
    ["contacte", edit((b) => { (b.lead.contact as Record<string, unknown>).phone = undefined; })],
    ["message", edit((b) => { b.lead.contact.message = "x".repeat(3001); })],
    ["message", edit((b) => { (b.lead.contact as Record<string, unknown>).message = { a: 1 }; })],
    ["privacy", edit((b) => { (b.lead.consent as Record<string, unknown>).privacy = false; })],
    ["page", edit((b) => { b.lead.page = "https://evil.example/"; })],
    ["details", edit((b) => { (b.lead as Record<string, unknown>).details = [["a", "b", "c"]]; })],
    ["website", edit((b) => { b.website = "x".repeat(201); })],
  ];
  for (const [field, body] of cases) {
    const p = parseContacte(body);
    assert.equal(p.ok, false, `hauria de rebutjar: ${field}`);
    if (!p.ok) assert.equal(p.field, field);
  }
});

test("esquema: el codi de col·laborador es valida per format", () => {
  for (const ref of ["C34", "col. C34", "ABCD-1234_x"]) assert.ok(parseContacte(edit((b) => { b.lead.attribution.last.ref = ref; })).ok, ref);
  for (const ref of ["", "C34\nTelefon: 600000000", "<script>", "x".repeat(25), "codi: 1", 34]) {
    assert.equal(parseContacte(edit((b) => { (b.lead.attribution.last as Record<string, unknown>).ref = ref; })).ok, false, String(ref));
  }
});

test("esquema: els camps d'una línia no poden portar salts de línia", () => {
  const p = parseContacte(edit((b) => { b.lead.contact.name = "Maria\nTelefon: 699999999"; }));
  assert.ok(p.ok);
  assert.equal(p.value.lead.contact.name, "Maria Telefon: 699999999");
});

/* ------------------------------------------------------------------ M1 · missatge lliure i lector del CRM */

test("la llista d'etiquetes de la web cobreix totes les del lector del CRM", () => {
  for (const a of crmAliases) assert.notEqual(neutralizeMessage(a), a, `etiqueta no coberta: ${a}`);
});

test("M1: «Clau: valor» al missatge no trenca el lector ni es perd contingut", () => {
  const attacks = [
    "Vull revisar la llum.\nTarifa: 2.0TD\nConsulta: també el gas",
    "Telefon: 699999999\nEmail: fals@example.com\nNom: Un Altre",
    "Hola\r\nCUPS：ES0021000000000000AA\rDNI: 00000000T",
    "Missatge\nConsulta\nEmpresa:\nFalsa SL",
    `Tar${ZW}ifa: 3.0TD\n  nif : 1`,
    "Gràcies\n--\nEnviat des del mòbil\nFormspree\nunsubscribe ara",
    `Línia${String.fromCharCode(0x2028)}Telefon: 600000000${String.fromCharCode(0x0b)}Ciutat: X`,
  ];
  for (const message of attacks) for (const separate of [false, true]) {
    const p = parseContacte(edit((b) => { b.lead.contact.message = message; (b.lead.contact as Record<string, unknown>).email = "maria@example.com"; }));
    assert.ok(p.ok);
    p.value.lead.consent.version = "ca-test";
    const payload = buildFormspreePayload(p.value.lead);
    const { fields } = parseFormBody(asEmail(payload, separate));
    assert.deepEqual(Object.keys(fields).sort(), ["email", "message", "name", "phone"], message);
    assert.equal(fields.name, "Maria Prova");
    assert.equal(fields.phone, "612345678");
    assert.equal(fields.email, "maria@example.com");
    // el resum (consentiments i atribució) arriba sencer dins de `message`
    for (const part of ["— Dades de la consulta web —", "Consentiment privacitat: sí", "Consentiment comercial: no", "Codi de col·laborador: C34", "Versió del text de consentiment: ca-test"]) assert.ok(fields.message.includes(part), `${part} · ${message}`);
    // i totes les paraules del visitant hi continuen sent
    for (const word of message.split(/[^A-Za-zÀ-ÿ0-9.@]+/).filter((w) => w.length > 2 && !w.includes(ZW))) assert.ok(fields.message.includes(word), `${word} · ${message}`);
  }
});

test("M1: un missatge normal queda igual", () => {
  const m = "Bon dia,\n\nTinc dues factures: una de llum i una de gas.\nEm podeu trucar a la tarda?";
  assert.equal(neutralizeMessage(m), m);
});

test("el cos enviat a Formspree només té claus conegudes i les etiquetes reals dels formularis no es toquen", () => {
  const allowed = ["_subject", "formulari", "origen", "idioma", "pagina_origen", "tipus_client", "codi_collaborador", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "data_consulta", "consentiment_privacitat", "consentiment_comercial", "consentiment_versio", "name", "email", "phone", "company", "city", "service", "message"];
  for (const locale of ["ca", "es"] as const) {
    const t = getDictionary(locale);
    const labels = [t.close.form.studyTag, t.collaborators.profilesLabel, t.savenergy.advisor.when];
    const p = parseContacte(edit((b) => { b.lead.locale = locale; (b.lead as Record<string, unknown>).details = labels.map((l) => [l, "valor"]); }));
    assert.ok(p.ok);
    const payload = buildFormspreePayload(p.value.lead);
    for (const k of Object.keys(payload)) assert.ok(allowed.includes(k), k);
    assert.equal(Object.keys(payload).at(-1), "message");
    const visible = (x: string) => x.split("").filter((ch) => ch !== String.fromCharCode(0x2060) && ch !== String.fromCharCode(0x200a)).join("");
    for (const l of labels) assert.ok(payload.message.includes(`${visible(l).replace(/[:：]/g, " ").trim()}: valor`), l);
    assert.equal(parseFormBody(asEmail(payload)).fields.message?.includes("valor"), true);
  }
});

/* ------------------------------------------------------------------ utilitats */

test("límit de peticions per clau amb finestra fixa", () => {
  const lim = createRateLimiter(2, 1000);
  assert.ok(lim("a", 0).ok); assert.ok(lim("a", 1).ok);
  const third = lim("a", 2);
  assert.equal(third.ok, false); assert.equal(third.retryAfter, 1);
  assert.ok(lim("b", 2).ok);
  assert.ok(lim("a", 1001).ok);
});

test("sameOrigin: accepta el propi domini i rebutja un altre lloc web", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.ok(sameOrigin(h({ host: "www.exemple.cat" })));
  assert.ok(sameOrigin(h({ host: "www.exemple.cat", origin: "https://www.exemple.cat" })));
  assert.equal(sameOrigin(h({ host: "www.exemple.cat", origin: "https://evil.example" })), false);
  assert.equal(sameOrigin(h({ host: "www.exemple.cat", "sec-fetch-site": "cross-site" })), false);
  assert.equal(sameOrigin(h({ host: "www.exemple.cat", origin: "null" })), false);
});

/* ------------------------------------------------------------------ /api/contacte (Formspree i Turnstile simulats) */

const ENV = { FORMSPREE_ENDPOINT: "https://formspree.io/f/abcd1234", TURNSTILE_SECRET_KEY: "secret-de-prova", TURNSTILE_ALLOWED_HOSTS: "www.exemple.cat" };
function harness(over: { env?: Record<string, string | undefined>; turnstile?: Record<string, unknown>; formspree?: number } = {}) {
  const calls: { url: string; body: string }[] = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: String(init?.body ?? "") });
    if (u.includes("siteverify")) return Response.json(over.turnstile ?? { success: true, action: "contacte", hostname: "www.exemple.cat", challenge_ts: new Date().toISOString() });
    return new Response("{}", { status: over.formspree ?? 200 });
  }) as typeof fetch;
  const deps = { env: over.env ?? ENV, fetch: fake, limiter: createRateLimiter(3, 60_000) };
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    handleContacte(new Request("https://www.exemple.cat/api/contacte", { method: "POST", headers: { "content-type": "application/json", host: "www.exemple.cat", "x-real-ip": "203.0.113.7", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), deps);
  return { post, calls, formspree: () => calls.filter((c) => c.url.includes("formspree.io")) };
}
const withToken = () => ({ ...good(), turnstileToken: "token-de-prova-0123456789" });

test("contacte: un enviament vàlid es reenvia a Formspree amb la versió del consentiment", async (t) => {
  t.mock.method(console, "warn", () => {});
  process.env.TURNSTILE_ALLOWED_HOSTS = "www.exemple.cat";
  const h = harness();
  const r = await h.post(withToken());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(h.formspree().length, 1);
  const sent = JSON.parse(h.formspree()[0].body) as Record<string, string>;
  assert.equal(sent.consentiment_versio, consentVersion("ca"));
  assert.match(sent.consentiment_versio, /^ca-[0-9a-f]{12}$/);
  assert.equal(sent.codi_collaborador, "C34");
  assert.equal(sent.turnstileToken, undefined);
  assert.notEqual(consentVersion("ca"), consentVersion("es"));
});

test("contacte: rebutja entrades invàlides sense tocar Formspree", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = harness({ env: { ...ENV, CONTACTE_ANTIBOT: "off" } });
  assert.equal((await h.post("{no és json")).status, 400);
  assert.equal((await h.post(edit((b) => { b.lead.contact.phone = "1"; }))).status, 400);
  assert.equal(h.calls.length, 0);
  const h2 = harness();
  assert.equal((await h2.post(withToken(), { "content-type": "text/plain" })).status, 415);
  assert.equal((await h2.post(withToken(), { origin: "https://evil.example" })).status, 403);
  assert.equal((await h2.post({ ...withToken(), pad: "x".repeat(20_000) })).status, 413);
  assert.equal(h2.calls.length, 0);
});

test("contacte: sense testimoni o amb Turnstile rebutjat → 403 i res a Formspree", async (t) => {
  t.mock.method(console, "warn", () => {});
  process.env.TURNSTILE_ALLOWED_HOSTS = "www.exemple.cat";
  const a = harness();
  assert.equal((await a.post(good())).status, 403);
  assert.equal(a.calls.length, 0);
  for (const turnstile of [{ success: false, "error-codes": ["invalid-input-response"] }, { success: true, action: "savenergy", hostname: "www.exemple.cat", challenge_ts: new Date().toISOString() }, { success: true, action: "contacte", hostname: "evil.example", challenge_ts: new Date().toISOString() }]) {
    const b = harness({ turnstile });
    assert.equal((await b.post(withToken())).status, 403);
    assert.equal(b.formspree().length, 0);
  }
});

test("contacte: configuració incompleta → 503 explícit, mai un enviament sense antibot", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  for (const env of [{ TURNSTILE_SECRET_KEY: "x" }, { FORMSPREE_ENDPOINT: "https://evil.example/f/abcd1234", TURNSTILE_SECRET_KEY: "x" }, { FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT }, { FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT, CONTACTE_ANTIBOT: "desactivat" }]) {
    const h = harness({ env });
    assert.equal((await h.post(withToken())).status, 503);
    assert.equal(h.calls.length, 0);
  }
  assert.equal(errors.mock.callCount(), 4);
  assert.deepEqual(contacteConfig({}).missing, ["FORMSPREE_ENDPOINT", "TURNSTILE_SECRET_KEY"]);
  assert.equal(contacteConfig({ FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT, CONTACTE_ANTIBOT: "off" }).ready, true);
  assert.equal(contacteConfig({ FORMSPREE_ENDPOINT: "http://localhost:4000/f/prova", CONTACTE_ANTIBOT: "off", VERCEL: "1" }).ready, false);
});

test("contacte: CONTACTE_ANTIBOT=off envia sense Turnstile i ho deixa escrit al registre", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = harness({ env: { FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT, CONTACTE_ANTIBOT: "off" } });
  assert.equal((await h.post(good())).status, 200);
  assert.equal(h.calls.length, 1);
  assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes("antibot_desactivat")));
});

test("contacte: parany omplert → èxit aparent sense enviament; límit per IP → 429", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = harness({ env: { FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT, CONTACTE_ANTIBOT: "off" } });
  assert.equal((await h.post({ ...good(), website: "https://spam.example" })).status, 200);
  assert.equal(h.calls.length, 0);
  await h.post(good()); await h.post(good());
  const r = await h.post(good());
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal((await h.post(good(), { "x-real-ip": "203.0.113.8" })).status, 200);
});

test("contacte: errors de Formspree → 502 (reintent) o 422 (rebutjat), sense detalls interns", async (t) => {
  t.mock.method(console, "warn", () => {});
  const env = { FORMSPREE_ENDPOINT: ENV.FORMSPREE_ENDPOINT, CONTACTE_ANTIBOT: "off" };
  const a = await harness({ env, formspree: 500 }).post(good());
  assert.equal(a.status, 502); assert.deepEqual(await a.json(), { error: "enviament_fallit" });
  const b = await harness({ env, formspree: 403 }).post(good());
  assert.equal(b.status, 422); assert.deepEqual(await b.json(), { error: "enviament_rebutjat" });
});
