import { notFound } from "next/navigation";

/**
 * Prototips de la fase 1 (/propostes i /concept-a|b|c): contenen xifres simulades i no són part de la web pública.
 * Només se serveixen si el desplegament es compila amb PREVIEW_PROTOTIPS=true (variable de servidor, desactivada per
 * defecte; s'avalua en compilar, perquè les pàgines són estàtiques). Sense la variable responen 404. No s'han esborrat.
 */
export const prototipsVisibles = process.env.PREVIEW_PROTOTIPS === "true";

export function nomesPrevisualitzacio() {
  if (!prototipsVisibles) notFound();
}

/** Encara que es previsualitzin, mai s'indexen. */
export const robotsPrototip = { index: false, follow: false } as const;
