// CÒPIA de només lectura del lector de correus del CRM (renovaciosC · src/core/lead-mail.ts: cleanText, formKeyOf i
// parseFormBody), per comprovar el contracte web → Formspree → CRM sense dependre de l'altre repositori. Si el lector
// canvia al CRM, cal actualitzar aquesta còpia (i CRM_LABELS / LABEL_LINE / FOOTER_LINE a src/site/lead/payload.ts).
export function cleanText(s: string | null | undefined, max = 20000): string {
  return (s ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "").slice(0, max).trim();
}
type FormKey = "name" | "phone" | "email" | "company" | "service" | "tariff" | "calculator" | "message" | "date" | "documents" | "taxId" | "cups" | "city" | "province" | "ignored";
function normKey(k: string) { return k.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
const KEY_ALIASES: Record<string, FormKey> = {};
const alias = (k: FormKey, ...names: string[]) => names.forEach((n) => (KEY_ALIASES[normKey(n)] = k));
alias("name", "nom", "nombre", "name", "fullname", "nomicognoms", "nomcomplet", "nombrecompleto", "nombreyapellidos", "nomcognoms", "personadecontacte", "personadecontacto", "contacte", "contacto");
alias("phone", "telefon", "telefono", "phone", "tel", "mobil", "movil", "mobile", "telefonmobil", "telefonodecontacto", "telefondecontacte", "whatsapp");
alias("email", "email", "correu", "correuelectronic", "correoelectronico", "correo", "mail", "emailaddress", "replyto", "_replyto", "e-mail");
alias("company", "empresa", "company", "raosocial", "razonsocial", "negoci", "negocio", "nomempresa", "nombreempresa");
alias("service", "servei", "servicio", "service", "serveis", "servicios", "serveiinteressat", "interes");
alias("tariff", "tarifa", "tariff", "tarifadacces", "tarifadeacceso", "peatge", "peaje");
alias("calculator", "dadescalculadora", "datoscalculadora", "calculadora", "calculator", "simulacio", "simulacion", "dadesdelacalculadora");
alias("message", "missatge", "mensaje", "message", "comentari", "comentaris", "comentario", "comentarios", "consulta", "observacions", "observaciones");
alias("date", "data", "fecha", "date");
alias("documents", "documentacio", "documentacion", "documents", "documentos", "adjunts", "adjuntos", "fitxers", "archivos");
alias("taxId", "nif", "cif", "nifcif", "dni", "nie", "dninie");
alias("cups", "cups", "codicups", "codigocups");
alias("city", "poblacio", "poblacion", "ciutat", "ciudad", "municipi", "municipio", "localitat", "localidad");
alias("province", "provincia");
alias("ignored", "subject", "_subject", "gotcha", "_gotcha", "next", "_next", "language", "idioma");
export const crmAliases = Object.keys(KEY_ALIASES);
const formKeyOf = (label: string): FormKey | null => KEY_ALIASES[normKey(label)] ?? null;
const FOOTER = /^(submitted|enviat|enviado|sent at|--\s*$|you are receiving|you received|this (email|message) was|unsubscribe|formspree|view (this )?submission|reply to|manage (your )?form|mark as spam)/i;

export function parseFormBody(text: string): { fields: Record<string, string>; known: number; unknownLabels: string[] } {
  const lines = cleanText(text, 60000).split("\n");
  const fields: Record<string, string> = {};
  const unknown: string[] = [];
  let cur: FormKey | null = null;
  let buf: string[] = [];
  const flush = () => { if (cur && cur !== "ignored") { const v = buf.join("\n").trim(); if (v && fields[cur] == null) fields[cur] = v; } cur = null; buf = []; };
  for (const raw of lines) {
    const line = raw.trim();
    const m = /^([A-Za-zÀ-ÿ_][A-Za-zÀ-ÿ0-9_ .'’·/-]{0,40}?)\s*[:：]\s*(.*)$/.exec(line);
    const k1 = m ? formKeyOf(m[1]) : null;
    const k2 = !m && line.length <= 40 ? formKeyOf(line) : null;
    if (k1) { flush(); cur = k1; buf = m![2] ? [m![2]] : []; continue; }
    if (k2) { flush(); cur = k2; continue; }
    if (FOOTER.test(line)) { flush(); continue; }
    if (cur) { if (line || buf.length) buf.push(line); continue; }
    if (m && m[1].length <= 30 && !/^https?$/i.test(m[1])) unknown.push(m[1]);
  }
  flush();
  return { fields, known: Object.keys(fields).length, unknownLabels: unknown.slice(0, 20) };
}

/** El correu de Formspree en els dos formats que el lector admet: «clau: valor» i clau i valor en línies separades. */
export const asEmail = (payload: Record<string, string>, separate = false) =>
  Object.entries(payload).filter(([k]) => !k.startsWith("_")).map(([k, v]) => (separate ? `${k}:\n${v}\n` : `${k}: ${v}`)).join("\n") + "\n\nSubmitted 10:00 AM - 02 December 2026";
