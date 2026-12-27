import { NextResponse, type NextRequest } from "next/server";
import { buildCsp } from "./lib/csp";

// Content-Security-Policy with a fresh nonce per page request (CODE-28). Next reads the nonce
// from the request's CSP header and adds it to its own inline scripts; app/layout.tsx gives it
// to the theme boot script (x-nonce). Every page is rendered per request already (the root
// layout reads cookies), so the nonce costs no static rendering. The fixed security headers
// come from next.config.ts.
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp({
    nonce,
    apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8080/api",
    dev: process.env.NODE_ENV === "development",
  });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not the build output, the image route, icons and files from public/
      // (anything with a file extension).
      source: "/((?!_next/static|_next/image|.*\\.[a-zA-Z0-9]+$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
