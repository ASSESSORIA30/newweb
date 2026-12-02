# Formularis · /api/contacte, Formspree i compatibilitat amb el CRM

- Connexió única: el navegador envia a **`/api/contacte`** (`src/site/lead/adapter.ts`, `useLeadForm` a `src/site/ui/forms.tsx`). La ruta (`src/app/api/contacte/route.ts` → `src/site/lead/server.ts`) valida, comprova l'antibot i reenvia a Formspree **des del servidor** (POST JSON, màx. 12 s). El navegador ja no coneix l'adreça de Formspree ni pot triar quins camps hi arriben.
- Nota: el codi publicat de www.assessoria30.com envia a `https://formspree.io/f/xreyrqbq`; la nova web fa servir l'endpoint indicat per Assessoria 3.0, ara a la variable `FORMSPREE_ENDPOINT`.

## Variables d'entorn (totes de servidor, tret de la clau pública de Turnstile)

| Variable | Obligatòria | Què passa si falta |
|---|---|---|
| `FORMSPREE_ENDPOINT` (`https://formspree.io/f/<id>`) | Sí | `/api/contacte` respon **503** i **cap formulari s'envia** (el visitant veu l'error amb reintent). No hi ha adreça per defecte al codi. |
| `TURNSTILE_SECRET_KEY` | Sí, si `CONTACTE_ANTIBOT` no és `off` | **503** a tots els enviaments (mai s'omet la verificació en silenci). |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Sí, si `CONTACTE_ANTIBOT` no és `off` (s'avalua en compilar) | El navegador no demana testimoni i el servidor respon **403**. El widget de Cloudflare ha d'admetre el domini de la web. |
| `CONTACTE_ANTIBOT` | No (`turnstile` per defecte) | `off` = decisió explícita d'enviar sense Turnstile (queden esquema, parany, origen i límit per IP); cada enviament ho anota al registre (`antibot_desactivat`). Qualsevol altre valor = `turnstile`. |
| `TURNSTILE_ALLOWED_HOSTS` | Recomanada | A Vercel s'admet el domini de la mateixa petició. Fora de Vercel, en producció, sense la variable es rebutja tot (`sense_dominis_admesos`). |
| `PREVIEW_PROTOTIPS` | No | Sense `true`, `/propostes` i `/concept-a|b|c` responen 404 (s'avalua en compilar). |
| `CSP_CONNECT_SRC` | No | Orígens addicionals per a `connect-src` (p. ex. l'emmagatzematge d'un entorn de proves). S'avalua en compilar. |

`NEXT_PUBLIC_FORMSPREE_ENDPOINT` ja no es fa servir: es pot esborrar de Vercel.

## Controls de `/api/contacte` (per ordre)

1. Origen propi (`Origin`/`Sec-Fetch-Site`) i `Content-Type: application/json` → 403 / 415.
2. Límit de **8 peticions per IP cada 10 minuts** → 429 amb `Retry-After`.
3. Cos de 16 KB com a màxim (bytes reals, lectura tallada) → 413.
4. Esquema estricte (`src/site/lead/schema.ts`): només les claus conegudes, tipus i longituds, telèfon/correu vàlids, consentiment de privacitat obligatori, pàgina i **codi de col·laborador validats per format** → 400 amb el nom del camp.
5. Parany (`website`): si ve ple es respon èxit i no s'envia res.
6. Turnstile (acció `contacte`, domini admès, repte de 5 min com a màxim) → 403.
7. El servidor construeix el cos de Formspree (`src/site/lead/payload.ts`), hi posa la seva hora i la versió del text de consentiment, i el reenvia. Errors de Formspree: 502 (reintent) o 422 (rebutjat).

Els registres només porten codis (`[contacte] turnstile_rebutjat motiu=…`), mai dades del visitant.

### Limitacions del límit per IP

El comptador viu **a la memòria de cada instància** de la funció: a Vercel n'hi pot haver diverses alhora i es buida en cada arrencada en fred, de manera que el límit real és «8 × instàncies». És un primer fre sense infraestructura, no una garantia. Per a un límit ferm cal una regla de *Rate Limiting* del Vercel Firewall sobre `/api/contacte` i `/api/savenergy/*`, o un magatzem compartit. La IP surt de les capçaleres de la plataforma (`x-vercel-forwarded-for`, `x-real-ip`): fiables a Vercel; en un altre allotjament només si el proxy les reescriu.

## Formularis i origen

| Formulari | Origen enviat (`origen`) |
|---|---|
| Contacte general (secció final) | `web-contacte` |
| Contacte amb «Soc: Empresa» | `web-empresa` (+ camp `company`) |
| CTA «Demana un estudi» (serveis) i «Sol·licita l'estudi» (SavEnergy) | `web-estudi-energetic` (+ servei) |
| Parla amb un assessor (trucada) | `web-assessorament` |
| Col·laboradors | `web-collaborador` |

Cada enviament inclou també `formulari`: `formulari-contacte-general`, `formulari-collaboradors` o `formulari-trucada-assessor` (i la línia «Formulari: …» dins de `message`, que és la que conserva el CRM).

## Ordre i camps (comprovat amb una còpia del lector `renovaciosC/src/core/lead-mail.ts`, sense modificar-lo)

1. Metadades primer: `origen`, `idioma`, `pagina_origen`, `tipus_client`, `codi_collaborador`, `utm_*`, `data_consulta`, `consentiment_privacitat`, `consentiment_comercial`, `consentiment_versio`. El lector del CRM **no les desa com a camps** (no són etiquetes reconegudes; `idioma` s'ignora explícitament), però surten al correu i a Formspree.
2. Camps reconeguts pel CRM: `name`, `email`, `phone`, `company`, `city`, `service` (sempre d'una sola línia).
3. `message` sempre l'últim i amb un resum llegible de les metadades: **és la manera que el CRM conservi** origen, UTM, tipus de client, codi de col·laborador i consentiments sense canviar-lo.
4. El camp visual «Telèfon o correu» es valida i s'envia com a `phone` o `email`.
5. Valors de metadades que coincideixen amb una etiqueta del CRM (p. ex. «empresa») s'envien amb un sufix perquè el lector no els confongui amb un camp.
6. **Text lliure del visitant** (`neutralizeMessage`): una línia que el lector llegiria com a camp («Tarifa: 2.0TD», «Consulta» sola, un peu tipus «Enviat…») es conserva amb la marca «› » al davant (i «(text)» si és només una etiqueta). No es perd contingut i el resum de consentiments no es pot truncar. El text es limita a 3.000 caràcters.

La prova de contracte és automàtica: `npm test` (`tests/contacte.test.ts`, amb la còpia del lector a `tests/lector-crm.copia.ts`). Si el lector del CRM canvia, cal actualitzar la còpia i les llistes de `payload.ts`.

## Consentiment i atribució

- **Versió del consentiment**: `consentiment_versio` (i la línia «Versió del text de consentiment» a `message`) és l'empremta SHA-256 dels textos de les caselles en la llengua del visitant (`ca-xxxxxxxxxxxx`). Canvia sola quan canvia el text; el text exacte de cada versió és a l'historial de git de `src/site/i18n`. L'hora del consentiment la posa el servidor.
- **Atribució (UTM i codi de col·laborador)**: només s'envia si el visitant ha acceptat «Atribució i anàlisi» al bàner de cookies. Si les rebutja o encara no ha triat, el lead arriba **sense UTM ni codi de col·laborador** (formularis i comparador). Si el negoci considera el codi de col·laborador estrictament necessari, primer cal donar-li base jurídica a la política i al bàner (pendent del propietari; vegeu `src/site/lead/tracking.ts`).

## Protecció al navegador

Parany, temps mínim d'emplenament (1,2 s), un sol enviament alhora, bloqueig de duplicats idèntics durant 10 minuts, errors amb reintent i dades conservades. Són comoditats: la protecció real és la del servidor.

## Proves

`npm test` (node:test, sense dependències noves; cal Node ≥ 22.18) cobreix l'esquema, el missatge, `/api/contacte` amb Formspree i Turnstile simulats i l'esquema de `/api/savenergy`. `npm run e2e:savenergy` necessita Playwright, que **no és a `devDependencies`** (no s'ha afegit per no engreixar la instal·lació): cal tenir-lo instal·lat a part i indicar-lo amb `NODE_PATH`.

## Pendent del propietari (no s'ha tocat)

- Textos legals (auditoria A1): entre altres, afegir Formspree i ara també **Cloudflare Turnstile als formularis clàssics** com a encarregats, i decidir la base jurídica de l'atribució.
- Xifres i testimonis «pendents de verificació» de la home (auditoria M6).
