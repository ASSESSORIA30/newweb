import type { NextConfig } from "next";

/*
 * Capçaleres de seguretat (auditoria M3). S'avaluen en COMPILAR: un canvi de variable demana un desplegament nou.
 *
 * CSP sense «nonce»: les pàgines són estàtiques (Cache Components) i un nonce obligaria a renderitzar-les a cada
 * petició. Per això `script-src` admet 'unsafe-inline' (els scripts en línia que injecta Next.js); la política continua
 * tancant els ORÍGENS: només el propi domini i Cloudflare Turnstile poden servir scripts, marcs o rebre connexions.
 *  · script/frame/connect → challenges.cloudflare.com: Turnstile (formularis i comparador).
 *  · connect → emmagatzematge de la pujada de factures del comparador (URL signada pel CRM), només si el comparador és
 *    actiu: per defecte *.supabase.co; CSP_CONNECT_SRC hi afegeix orígens exactes (p. ex. un entorn de proves).
 *  · Formspree NO hi és: ara s'hi envia des del servidor (/api/contacte), mai des del navegador.
 *  · Fonts (@fontsource) i imatges se serveixen del propi domini.
 * HSTS: 2 anys, sense `includeSubDomains` ni `preload` (afecten altres subdominis: decisió del propietari del domini).
 */
const isDev = process.env.NODE_ENV === "development";
const extraConnect = (process.env.CSP_CONNECT_SRC ?? "").split(/[\s,]+/).filter((o) => /^https?:\/\/[A-Za-z0-9.*-]+(:\d+)?$/.test(o));
const uploadOrigins = process.env.NEXT_PUBLIC_SAVENERGY_ENABLED === "true" ? ["https://*.supabase.co"] : [];
const TURNSTILE = "https://challenges.cloudflare.com";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} ${TURNSTILE}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src ${["'self'", TURNSTILE, ...uploadOrigins, ...extraConnect].join(" ")}`,
  `frame-src ${TURNSTILE}`,
  "worker-src 'self' blob:",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // només en producció: en local (http://localhost) no té sentit i molesta
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000" }]),
];

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  devIndicators: false,
  partialPrefetching: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
