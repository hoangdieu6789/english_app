import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // No next/image in this app (icons are static files), so the server never needs sharp/libvips:
  // leave the ~16 MB native image library out of the standalone output.
  outputFileTracingExcludes: {
    "*": ["node_modules/@img/**", "node_modules/sharp/**"],
  },
  images: { unoptimized: true },
  poweredByHeader: false,
  // Dependency upgrades wait for David's decision (docs/optimize-plan.md section D): don't let
  // `next dev`/`next build` stop and tell coding agents to upgrade by themselves.
  experimental: { agentUpgrade: false },
};

export default nextConfig;
