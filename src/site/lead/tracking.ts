"use client";

import { CONSENT_EVENT, hasAnalyticsConsent, type ConsentState } from "../consent/consent";

/**
 * Lead attribution, captured in the browser only (no server cost):
 * - utm_*, gclid/fbclid, collaborator referral code (?ref= or ?col=), landing page, referrer.
 * - Without "analytics" consent (rejected or not chosen yet) nothing is stored AND nothing is attached to a lead:
 *   no UTM, no click ids and no collaborator code leave the browser (audit M7). The cookie banner tells the
 *   visitor that the origin is only remembered "with your permission", so the lead must honour it.
 *   If the business decides the collaborator code is strictly necessary (contract with the collaborator), that
 *   needs its own legal basis in the privacy policy and banner first; then only `ref` may be returned here.
 * - With "analytics" consent: first touch kept 90 days (localStorage), last touch per session (sessionStorage).
 */
export type Attribution = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  gclid?: string;
  fbclid?: string;
  ref?: string;
  landing: string;
  referrer: string;
  at: string;
};

const KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"] as const;
const FIRST = "a30.attribution.first.v1";
const LAST = "a30.attribution.last.v1";
const TTL = 90 * 24 * 3600 * 1000;

let memory: Attribution | null = null;

function read(): Attribution {
  const q = new URLSearchParams(window.location.search);
  const a: Attribution = { landing: window.location.pathname, referrer: document.referrer || "", at: new Date().toISOString() };
  for (const k of KEYS) {
    const v = q.get(k);
    if (v) a[k] = v.slice(0, 120);
  }
  // Codis de col·laborador: tant els d'enllaç (4–16) com els històrics curts (p. ex. «C34» o «col. C34»).
  // Aquí només es comprova la forma; qui decideix l'atribució és el servidor del CRM.
  const ref = (q.get("ref") || q.get("col") || "").normalize("NFKC").trim();
  if (ref && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,23}$/.test(ref)) a.ref = ref;
  return a;
}

function persist(now: Attribution) {
  try {
    const hasSignal = KEYS.some((k) => now[k]) || now.ref || (now.referrer && !now.referrer.includes(window.location.host));
    const first = localStorage.getItem(FIRST);
    const firstOk = first && Date.now() - Date.parse(JSON.parse(first).at) < TTL;
    if (!firstOk) localStorage.setItem(FIRST, JSON.stringify(now));
    if (hasSignal || !sessionStorage.getItem(LAST)) sessionStorage.setItem(LAST, JSON.stringify(now));
  } catch {
    /* storage unavailable (private mode): attribution is best effort */
  }
}

function forget() {
  try {
    localStorage.removeItem(FIRST);
    sessionStorage.removeItem(LAST);
  } catch {
    /* nothing stored */
  }
}

let listening = false;
export function captureAttribution() {
  memory = read();
  if (hasAnalyticsConsent()) persist(memory);
  if (!listening) {
    listening = true;
    window.addEventListener(CONSENT_EVENT, (e) => {
      if ((e as CustomEvent<ConsentState>).detail.analytics) persist(memory ?? read());
      else forget();
    });
  }
}

export function getAttribution(): { first?: Attribution; last?: Attribution } {
  if (!hasAnalyticsConsent()) return {};
  const now = memory ?? read();
  try {
    const first = localStorage.getItem(FIRST);
    const last = sessionStorage.getItem(LAST);
    return { first: first ? JSON.parse(first) : undefined, last: last ? JSON.parse(last) : now };
  } catch {
    return { last: now };
  }
}

/** Conversion events go to window.dataLayer (in-page only); no third-party script is loaded. */
export function track(event: string, props: Record<string, unknown> = {}) {
  const w = window as unknown as { dataLayer?: unknown[] };
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push({ event, ...props });
}
