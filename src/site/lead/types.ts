// Shape shared by every lead form. No internal fields (commissions, tariff costs, agent notes)
// ever travel to the browser.
import type { Attribution } from "./tracking";

/** Origin of the enquiry: contact, business, collaborator, advisor callback or energy study. */
export type LeadKind = "contact" | "business" | "collaborator" | "callback" | "study";

export type LeadContact = {
  name: string;
  phone?: string;
  email?: string;
  company?: string;
  service?: string;
  city?: string;
  message?: string;
};

export type Lead = {
  kind: LeadKind;
  locale: "ca" | "es";
  contact: LeadContact;
  /** Extra answers shown to the advisor, as [label, value]. */
  details: [string, string][];
  clientType?: "particular" | "empresa";
  /** `at` i `version` els fixa el servidor (/api/contacte): hora de recepció i empremta del text acceptat. */
  consent: { privacy: boolean; marketing: boolean; at: string; text: string; version?: string };
  attribution: { first?: Attribution; last?: Attribution };
  page: string;
};

export type LeadResult = { ok: true } | { ok: false; reason: "network" | "server" | "rejected" | "limit"; status?: number };

export interface LeadAdapter {
  /** `antibot`: contenidor on Turnstile pot mostrar el repte si cal (normalment invisible). */
  submit(lead: Lead, honeypot?: string, antibot?: HTMLElement | null): Promise<LeadResult>;
}
