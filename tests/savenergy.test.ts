import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanRequest, cleanResponse, isOp } from "@/site/savenergy/schema";
import { clientIp, sign, turnstileHosts } from "@/site/savenergy/server";

const ids = { session: "0b6f5f0e-2f4c-4b1e-9a57-3c1d2e4f5a6b", access: "A".repeat(43) };
const open = () => ({ locale: "ca", consentVersion: "2026-11-sev1", consents: { privacitat_servei: true, factura_temporal: true }, mime: "application/pdf", bytes: 1200, turnstileToken: "t".repeat(20), startedAt: 1, website: "" });

test("llista blanca d'operacions", () => {
  for (const op of ["session", "analyse", "status", "confirm", "lead", "visit"]) assert.ok(isOp(op));
  for (const op of ["admin", "cleanup", "../session", ""]) assert.equal(isOp(op), false);
});

test("petició: només passen les claus conegudes de cada operació", () => {
  assert.deepEqual(cleanRequest("visit", { qualsevol: "cosa", turnstile: "verificat" }), {});
  assert.deepEqual(cleanRequest("status", { ...ids, admin: true, turnstile: "verificat" }), ids);
  const s = cleanRequest("session", { ...open(), turnstile: "verificat", role: "admin", utm: { source: "google", altre: "x" } });
  assert.ok(s);
  assert.equal("turnstile" in s, false);
  assert.equal("role" in s, false);
  assert.deepEqual(s.utm, { source: "google" });
  const l = cleanRequest("lead", { ...ids, idempotencyKey: ids.session, name: "Maria", phone: "612345678", email: "", acceptCommercial: false, website: "", partner: "x" });
  assert.deepEqual(Object.keys(l ?? {}).sort(), ["acceptCommercial", "access", "email", "idempotencyKey", "name", "phone", "session", "website"]);
  assert.deepEqual(cleanRequest("confirm", { ...ids, values: { "kwh.P1": 120, periodTo: "2026-10-31", days: null } }), { ...ids, values: { "kwh.P1": 120, periodTo: "2026-10-31", days: null } });
});

test("petició: tipus, formats i longituds invàlids es rebutgen", () => {
  const bad: [Parameters<typeof cleanRequest>[0], unknown][] = [
    ["session", []], ["session", null], ["status", {}], ["status", { session: "1", access: ids.access }], ["analyse", { ...ids, access: "curt" }],
    ["session", { ...open(), mime: "text/html" }], ["session", { ...open(), bytes: -1 }], ["session", { ...open(), locale: "fr" }],
    ["session", { ...open(), consents: { privacitat_servei: true, factura_temporal: false } }], ["session", { ...open(), ref: "x".repeat(41) }],
    ["session", { ...open(), utm: { source: "x".repeat(121) } }],
    ["confirm", { ...ids, values: { "__proto__x": 1 } }], ["confirm", { ...ids, values: { days: "x".repeat(13) } }], ["confirm", { ...ids, values: { days: { $gt: 0 } } }], ["confirm", ids],
    ["lead", { ...ids, idempotencyKey: "no-uuid", name: "Maria" }], ["lead", { ...ids, idempotencyKey: ids.session, name: "M" }], ["lead", { ...ids, idempotencyKey: ids.session, name: "Maria", phone: "9".repeat(31) }],
  ];
  for (const [op, body] of bad) assert.equal(cleanRequest(op, body), null, `${op} ${JSON.stringify(body)}`);
});

const alt = { rank: 1, label: "Oferta 1", product: null, contractType: "fix", permanence: "Sense permanència", priceGuaranteeMonths: 12, conditions: ["c"], annualCost: 900, monthlyCost: 75, saving: 100, savingMonthly: 8.3, savingPct: 10, validTo: null, commission: 55, supplierId: "intern" };
const state = (outcome: unknown) => ({ status: "resultat", readStatus: "ok", cupsMasked: "ES…AA", fields: [{ key: "days", value: 30, unit: "dies", status: "llegit", confidence: 0.9 }], missing: [], missingPrices: [], toConfirm: ["days"], energy: "luz", periods: { energy: 3, power: 2 }, outcome, contactRequested: false, internal: { cost: 1 }, cups: "ES0021000000000000AA" });

test("resposta: només arriben al navegador els camps públics", () => {
  const out = cleanResponse("confirm", true, state({ kind: "resultat", asOf: "2026-12-01", current: { annualCost: 1000, monthlyCost: 83.3 }, alternatives: [alt], hypotheses: ["h"], supplierDisplay: "anonim", basis: "anual", internal: { marge: 1 } })) as Record<string, unknown>;
  const text = JSON.stringify(out);
  for (const secret of ["internal", "commission", "supplierId", "confidence", "ES0021000000000000AA", "marge"]) assert.equal(text.includes(secret), false, secret);
  assert.equal((out.outcome as { alternatives: unknown[] }).alternatives.length, 1);
  assert.deepEqual(out.fields, [{ key: "days", value: 30, unit: "dies", status: "llegit" }]);
  assert.deepEqual(cleanResponse("visit", true, { ok: true, sips: true, settings: { x: 1 } }), { ok: true, sips: true });
  assert.deepEqual(cleanResponse("lead", true, { ok: true, reference: "ABCD1234", leadId: 7 }), { ok: true, reference: "ABCD1234" });
});

test("resposta: els errors del CRM es redueixen a un codi", () => {
  assert.deepEqual(cleanResponse("status", false, { error: "limit_ip", stack: "at x (y.ts:1)" }), { error: "limit_ip" });
  assert.deepEqual(cleanResponse("status", false, { error: "relation \"sev_sessions\" does not exist" }), { error: "error_intern" });
  assert.deepEqual(cleanResponse("status", false, null), { error: "error_intern" });
  assert.equal(cleanResponse("status", true, "text"), null);
});

test("resposta: un resultat sense ofertes es deriva a un assessor (B1)", () => {
  for (const alternatives of [[], undefined, [{ label: "sense xifres" }]]) {
    const out = cleanResponse("confirm", true, state({ kind: "resultat", current: { annualCost: 1000, monthlyCost: 83.3 }, alternatives, hypotheses: [] })) as { outcome: { kind: string; reason: string } };
    assert.equal(out.outcome.kind, "assessor");
    assert.equal(out.outcome.reason, "sense_tarifes");
  }
});

test("resposta de sessió: l'URL de pujada ha de ser HTTPS", () => {
  const s = (url: string) => ({ ...ids, expiresAt: "2026-12-03T00:00:00Z", maxBytes: 8388608, upload: { url, method: "PUT", headers: { "content-type": "application/pdf", "x-upsert": "false", bad: 1 } }, intern: 1 });
  assert.deepEqual(cleanResponse("session", true, s("https://emmagatzematge.example/u/1")), { ...ids, expiresAt: "2026-12-03T00:00:00Z", maxBytes: 8388608, upload: { url: "https://emmagatzematge.example/u/1", method: "PUT", headers: { "content-type": "application/pdf", "x-upsert": "false" } } });
  assert.equal(cleanResponse("session", true, s("http://emmagatzematge.example/u/1")), null);
  assert.equal(cleanResponse("session", true, s("javascript:alert(1)"), true), null);
  assert.ok(cleanResponse("session", true, s("http://localhost:4210/upload/1"), true));
  assert.equal(cleanResponse("session", true, s("http://localhost:4210/upload/1")), null);
});

test("IP del visitant i dominis de Turnstile", () => {
  const env = { ...process.env };
  try {
    delete process.env.VERCEL; delete process.env.TURNSTILE_ALLOWED_HOSTS;
    assert.equal(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" })), "203.0.113.9");
    assert.equal(clientIp(new Headers({ "x-real-ip": "no és una ip" })), "0.0.0.0");
    assert.equal(clientIp(new Headers({ "x-vercel-forwarded-for": "198.51.100.1", "x-real-ip": "203.0.113.9" })), "203.0.113.9");
    process.env.VERCEL = "1";
    assert.equal(clientIp(new Headers({ "x-vercel-forwarded-for": "198.51.100.1", "x-real-ip": "203.0.113.9" })), "198.51.100.1");
    assert.deepEqual(turnstileHosts("www.exemple.cat:443"), ["www.exemple.cat"]);
    delete process.env.VERCEL;
    (process.env as Record<string, string>).NODE_ENV = "production";
    assert.deepEqual(turnstileHosts("evil.example"), []); // fora de Vercel, en producció, la capçalera no es creu
    process.env.TURNSTILE_ALLOWED_HOSTS = "https://www.exemple.cat/, exemple.cat";
    assert.deepEqual(turnstileHosts("evil.example"), ["www.exemple.cat", "exemple.cat"]);
  } finally {
    process.env = env;
  }
});

test("signatura: canvia amb el cos i amb la IP", () => {
  const a = sign("k".repeat(40), "POST", "/p", "{}", "203.0.113.9", 1_700_000_000_000);
  assert.match(a["x-a30-signature"], /^[0-9a-f]{64}$/);
  assert.equal(a["x-a30-ts"], "1700000000");
  assert.notEqual(a["x-a30-nonce"], sign("k".repeat(40), "POST", "/p", "{}", "203.0.113.9")["x-a30-nonce"]);
});
