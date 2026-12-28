// Security headers (CODE-28). The Content-Security-Policy is built per request in proxy.ts
// (a fresh nonce for Next's inline scripts and the theme boot script); the fixed headers are
// set for every path in next.config.ts. Pure functions, no imports: also used by
// scripts/csp.test.mjs.

/** The origin of the API base URL ("http://localhost:8080/api" -> "http://localhost:8080"), or "" when invalid. */
export function apiOrigin(apiBaseUrl: string | undefined): string {
  if (!apiBaseUrl) return "";
  try {
    const u = new URL(apiBaseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

export type CspOptions = {
  nonce: string;
  /** NEXT_PUBLIC_API_BASE_URL: in the cluster the same origin as the page, in dev another port. */
  apiBaseUrl?: string;
  /** next dev: React needs eval for its debugging stacks. */
  dev?: boolean;
};

/**
 * The CSP for an HTML page.
 * - script-src: own files + the request nonce (Next adds it to its inline RSC scripts; the
 *   theme boot script gets it in app/layout.tsx). No 'unsafe-inline', no 'strict-dynamic'.
 * - style-src 'unsafe-inline': React `style={...}` attributes are everywhere and a nonce cannot
 *   cover style attributes (and a nonce next to 'unsafe-inline' would switch it off).
 * - img/media blob: + data:: recordings and fetched lesson audio play from object URLs.
 * - img-src https://img.vietqr.io: the VietQR Quick Link image of the bank-transfer page
 *   (/upgrade, SUB-001 P2); images only, no other directive allows it.
 * - frame-src: YouTube lessons (youtube-nocookie embed).
 * - no upgrade-insecure-requests: the cluster on the Mac serves plain http.
 */
export function buildCsp({ nonce, apiBaseUrl, dev = false }: CspOptions): string {
  const api = apiOrigin(apiBaseUrl);
  const withApi = (...sources: string[]) => [...sources, api].filter(Boolean).join(" ");
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${withApi("'self'", "blob:", "data:")} https://img.vietqr.io`,
    // Imported listening lessons may play audio straight from the source site (VOA etc.);
    // media can't run code, so any http(s) host is allowed here.
    `media-src ${withApi("'self'", "blob:", "data:")} https: http:`,
    "font-src 'self'",
    `connect-src ${withApi("'self'")}`,
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  return directives.join("; ");
}

/** Headers for every response (next.config.ts headers()). */
export const STATIC_SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Microphone: recording. Geolocation: the "time" theme asks once for sunrise/sunset
  // (lib/theme). No camera.
  { key: "Permissions-Policy", value: "microphone=(self), camera=(), geolocation=(self)" },
];
