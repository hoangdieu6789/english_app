import type { NextConfig } from "next";
import { STATIC_SECURITY_HEADERS } from "./lib/csp";

const nextConfig: NextConfig = {
  output: "standalone",
  // No next/image in this app (icons are static files), so the server never needs sharp/libvips:
  // leave the ~16 MB native image library out of the standalone output.
  // capsize-font-metrics.json (4.2 MB) is read only by next/dist/server/font-utils.js, which only
  // the next/font loader requires at `next build`; the running server never loads it.
  outputFileTracingExcludes: {
    "*": [
      "node_modules/@img/**",
      "node_modules/sharp/**",
      "node_modules/next/dist/server/capsize-font-metrics.json",
    ],
  },
  images: { unoptimized: true },
  poweredByHeader: false,
  // Dependency upgrades wait for David's decision (docs/optimize-plan.md section D): don't let
  // `next dev`/`next build` stop and tell coding agents to upgrade by themselves.
  experimental: { agentUpgrade: false },
  // X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy on every response. The
  // Content-Security-Policy needs a per-request nonce, so proxy.ts sets it (pages only).
  async headers() {
    return [{ source: "/:path*", headers: STATIC_SECURITY_HEADERS }];
  },
};

export default nextConfig;
