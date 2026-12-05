import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@greenthread/passport", "@greenthread/schema"],
  poweredByHeader: false,
  // do not write AGENTS.md / upgrade notes into the repo during `next dev`
  agentRules: false,
  experimental: { agentUpgrade: false },
  serverExternalPackages: ["pdf-lib", "qrcode"],
  async rewrites() {
    return [{ source: "/.well-known/greenthread-key", destination: "/well-known/greenthread-key" }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "x-content-type-options", value: "nosniff" },
          { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
          { key: "x-frame-options", value: "DENY" },
        ],
      },
    ];
  },
};

export default config;
