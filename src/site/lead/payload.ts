// Construcció del cos que s'envia a Formspree. Mòdul pur (sense API del navegador ni secrets): el fa servir el
// servidor (/api/contacte) i les proves unitàries.
import type { Lead, LeadKind } from "./types";

/*
 * Compatibility with the CRM mail reader (renovaciosC · src/core/lead-mail.ts, read only):
 *  - It recognises these labels: name, phone, email, company, service, message (plus city, date, tariff…).
 *  - Unknown labels are NOT stored; a line that follows a recognised field is appended to it.
 *  - "idioma", "_subject" and "_gotcha" are ignored.
 * So: metadata goes FIRST (before any recognised field, where the reader ignores it) with values that are
 * never a recognised label, the contact fields follow, and `message` goes LAST and always carries a
 * readable summary of the metadata, so the CRM keeps origin, UTM, client type, referral code and consents.
 */

const ORIGIN: Record<LeadKind, { code: string; ca: string; es: string }> = {
  contact: { code: "web-contacte", ca: "Contacte general", es: "Contacto general" },
  business: { code: "web-empresa", ca: "Captació d’empreses", es: "Captación de empresas" },
  collaborator: { code: "web-collaborador", ca: "Captació de col·laboradors", es: "Captación de colaboradores" },
  callback: { code: "web-assessorament", ca: "Sol·licitud d’assessorament (trucada)", es: "Solicitud de asesoramiento (llamada)" },
  study: { code: "web-estudi-energetic", ca: "Sol·licitud d’estudi energètic", es: "Solicitud de estudio energético" },
};

// Labels the CRM reader maps to a field (normalised like its normKey). A metadata value equal to one of
// these, alone on a line, would start that field; such values get a harmless suffix.
const CRM_LABELS = new Set(
  "nom nombre name fullname nomicognoms nomcomplet nombrecompleto nombreyapellidos nomcognoms personadecontacte personadecontacto contacte contacto telefon telefono phone tel mobil movil mobile telefonmobil telefonodecontacto telefondecontacte whatsapp email correu correuelectronic correoelectronico correo mail emailaddress replyto empresa company raosocial razonsocial negoci negocio nomempresa nombreempresa servei servicio service serveis servicios serveiinteressat interes tarifa tariff tarifadacces tarifadeacceso peatge peaje dadescalculadora datoscalculadora calculadora calculator simulacio simulacion dadesdelacalculadora missatge mensaje message comentari comentaris comentario comentarios consulta observacions observaciones data fecha date documentacio documentacion documents documentos adjunts adjuntos fitxers archivos nif cif nifcif dni nie dninie cups codicups codigocups poblacio poblacion ciutat ciudad municipi municipio localitat localidad provincia subject gotcha next language idioma".split(" "),
);
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** Cert si el text, tot sol, és una etiqueta que el lector del CRM convertiria en un camp. */
export const isCrmLabel = (s: string) => CRM_LABELS.has(norm(s));
const safe = (v: string) => {
  const s = v.replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  return isCrmLabel(s) ? `${s} (valor)` : s;
};

// Les mateixes regles que aplica el lector del CRM a cada línia (parseFormBody): «Etiqueta: valor», una etiqueta
// sola en una línia curta, i les línies de peu de Formspree, que tanquen el camp en curs.
const LABEL_LINE = /^([A-Za-zÀ-ÿ_][A-Za-zÀ-ÿ0-9_ .'’·/-]{0,40}?)\s*[:：]\s*(.*)$/;
const FOOTER_LINE = /^(submitted|enviat|enviado|sent at|--\s*$|you are receiving|you received|this (email|message) was|unsubscribe|formspree|view (this )?submission|reply to|manage (your )?form|mark as spam)/i;
// Caràcters que el lector elimina abans de llegir (control i amplada zero): s'eliminen aquí també, perquè no
// puguin amagar una etiqueta («Tar\u200Bifa:»).
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/**
 * Neutralitza el text lliure del visitant perquè cap línia seva obri o tanqui un camp al lector del CRM
 * (auditoria M1). No es perd contingut: les línies conflictives es conserven amb una marca de cita («› ») i, si
 * la línia és només una etiqueta, amb el sufix «(text)». La resta de línies i els salts de línia queden iguals.
 */
export function neutralizeMessage(text: string, max = 3000): string {
  const lines = text.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").replace(/[\u000B\u000C]/g, "\n").replace(INVISIBLE, "").slice(0, max).split("\n");
  return lines
    .map((raw) => {
      const line = raw.trim();
      if (!line) return "";
      const m = LABEL_LINE.exec(line);
      let out = (m && isCrmLabel(m[1])) || FOOTER_LINE.test(line) ? `› ${line}` : line;
      if (out.length <= 48 && isCrmLabel(out)) out = `${out.startsWith("› ") ? out : `› ${out}`} (text)`;
      return out;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Etiqueta d'una resposta addicional («Perfil», «Quan et va bé»): una sola línia, sense «:» i mai una etiqueta del CRM. */
const safeLabel = (k: string) => {
  const s = k.replace(/[\r\n:：]+/g, " ").replace(INVISIBLE, "").trim().slice(0, 60);
  return isCrmLabel(s) ? `${s} (web)` : s;
};

export function buildFormspreePayload(lead: Lead): Record<string, string> {
  const o = ORIGIN[lead.kind];
  const es = lead.locale === "es";
  const a = lead.attribution.last ?? lead.attribution.first;
  const f = lead.attribution.first;
  const ref = a?.ref ?? f?.ref;
  const utm = (k: "utm_source" | "utm_medium" | "utm_campaign" | "utm_term" | "utm_content") => a?.[k] ?? f?.[k];
  const yes = "sí";
  const no = "no";
  const version = lead.consent.version;

  // 1 · Metadata (ignored by the CRM reader as separate fields, kept in Formspree and in the email).
  const meta: [string, string | undefined][] = [
    ["_subject", `Web A3 · ${o[lead.locale]} · ${lead.contact.name}`],
    ["formulari", lead.kind === "collaborator" ? "formulari-collaboradors" : lead.kind === "callback" ? "formulari-trucada-assessor" : "formulari-contacte-general"],
    ["origen", o.code],
    ["idioma", lead.locale],
    ["pagina_origen", lead.page],
    ["tipus_client", lead.clientType ? `client-${lead.clientType}` : undefined],
    ["codi_collaborador", ref],
    ["utm_source", utm("utm_source")],
    ["utm_medium", utm("utm_medium")],
    ["utm_campaign", utm("utm_campaign")],
    ["utm_term", utm("utm_term")],
    ["utm_content", utm("utm_content")],
    ["data_consulta", lead.consent.at],
    ["consentiment_privacitat", lead.consent.privacy ? `acceptat ${lead.consent.at}` : no],
    ["consentiment_comercial", lead.consent.marketing ? `acceptat ${lead.consent.at}` : no],
    ["consentiment_versio", version],
  ];

  // 2 · Readable summary appended to the message (this is what the CRM stores).
  const L = es
    ? { head: "— Datos de la consulta web —", form: "Formulario", formGen: "Contacto general", formCol: "Colaboradores", formCall: "Llamada de un asesor", origin: "Origen de la consulta", page: "Página de origen", lang: "Lengua", type: "Tipo de cliente", ref: "Código de colaborador", utm: "Campaña (UTM)", when: "Fecha de la consulta", priv: "Consentimiento privacidad", mkt: "Consentimiento comercial", ver: "Versión del texto de consentimiento" }
    : { head: "— Dades de la consulta web —", form: "Formulari", formGen: "Contacte general", formCol: "Col·laboradors", formCall: "Trucada d’un assessor", origin: "Origen de la consulta", page: "Pàgina d’origen", lang: "Llengua", type: "Tipus de client", ref: "Codi de col·laborador", utm: "Campanya (UTM)", when: "Moment de la consulta", priv: "Consentiment privacitat", mkt: "Consentiment comercial", ver: "Versió del text de consentiment" };
  const utmLine = [utm("utm_source"), utm("utm_medium"), utm("utm_campaign"), utm("utm_term"), utm("utm_content")].filter(Boolean).join(" / ");
  const oneLine = (v: string) => v.replace(/[\r\n]+/g, " ");
  const summary = [
    L.head,
    `${L.form}: ${lead.kind === "collaborator" ? L.formCol : lead.kind === "callback" ? L.formCall : L.formGen}`,
    `${L.origin}: ${o[lead.locale]} (${o.code})`,
    `${L.page}: ${oneLine(lead.page)}`,
    `${L.lang}: ${lead.locale}`,
    lead.clientType ? `${L.type}: ${lead.clientType}` : null,
    ...lead.details.filter(([k, v]) => v && safeLabel(k)).map(([k, v]) => `${safeLabel(k)}: ${oneLine(v)}`),
    ref ? `${L.ref}: ${oneLine(ref)}` : null,
    utmLine ? `${L.utm}: ${oneLine(utmLine)}` : null,
    `${L.when}: ${lead.consent.at}`,
    `${L.priv}: ${lead.consent.privacy ? yes : no}`,
    `${L.mkt}: ${lead.consent.marketing ? yes : no}`,
    version ? `${L.ver}: ${version}` : null,
  ].filter(Boolean);

  const c = lead.contact;
  // El text del visitant es neutralitza (M1) i es limita abans d'afegir-hi el resum: el resum no es retalla mai.
  const message = [c.message ? neutralizeMessage(c.message) : "", summary.join("\n")].filter(Boolean).join("\n\n");

  // 3 · Fields the CRM recognises, message last.
  const known: [string, string | undefined][] = [
    ["name", c.name],
    ["email", c.email],
    ["phone", c.phone],
    ["company", c.company],
    ["city", c.city],
    ["service", c.service],
    ["message", message],
  ];

  const out: Record<string, string> = {};
  for (const [k, v] of meta) if (v) out[k] = k === "_subject" ? oneLine(v).slice(0, 150) : safe(v);
  for (const [k, v] of known) if (v && v.trim()) out[k] = k === "message" ? v.slice(0, 4800) : oneLine(v).trim().slice(0, 300);
  return out;
}
