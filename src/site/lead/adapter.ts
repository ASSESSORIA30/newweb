"use client";

import { turnstileToken } from "../savenergy/client";
import { track } from "./tracking";
import type { Lead, LeadAdapter, LeadResult } from "./types";

/*
 * The one connection of every lead form: POST to /api/contacte (same origin). The server validates the
 * schema, checks Turnstile, applies a rate limit and forwards to Formspree; the Formspree address and the
 * shape of the email (src/site/lead/payload.ts) are server-only. The visitor never leaves the page.
 */
const ENDPOINT = "/api/contacte";
const ANTIBOT = !!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

async function send(body: unknown, timeoutMs = 25000): Promise<LeadResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(ENDPOINT, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: ctrl.signal });
    if (res.ok) return { ok: true };
    // 429: too many attempts. Other 4xx: the content was refused. 5xx: try again later.
    return { ok: false, reason: res.status === 429 ? "limit" : res.status >= 500 ? "server" : "rejected", status: res.status };
  } catch {
    return { ok: false, reason: "network" };
  } finally {
    clearTimeout(timer);
  }
}

export const apiLeadAdapter: LeadAdapter = {
  async submit(lead: Lead, honeypot?: string, antibot?: HTMLElement | null): Promise<LeadResult> {
    let token: string | undefined;
    // Turnstile only when this deployment has a site key; whether a token is mandatory is the server's decision
    // (CONTACTE_ANTIBOT). Normally invisible; it only asks for interaction when Cloudflare needs it.
    if (ANTIBOT && antibot) {
      try {
        token = await turnstileToken(antibot, lead.locale, "contacte");
      } catch {
        track("lead_error", { kind: lead.kind, locale: lead.locale, step: "antibot" });
        return { ok: false, reason: "rejected" };
      }
    }
    const res = await send({ lead, website: honeypot ?? "", ...(token ? { turnstileToken: token } : {}) });
    track(res.ok ? "lead_submit" : "lead_error", { kind: lead.kind, locale: lead.locale, source: lead.attribution.last?.utm_source, ref: lead.attribution.last?.ref });
    return res;
  },
};

export const leadAdapter: LeadAdapter = apiLeadAdapter;
