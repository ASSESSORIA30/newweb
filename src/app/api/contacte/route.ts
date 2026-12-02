import { handleContacte } from "@/site/lead/server";

// Turnstile (màx. 8 s) + Formspree (màx. 12 s) caben dins del límit de la funció.
export const maxDuration = 30;

/** Únic punt d'entrada dels formularis clàssics: valida, comprova l'antibot i reenvia a Formspree des del servidor. */
export async function POST(req: Request) {
  return handleContacte(req);
}
