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
  // the Content-Security-Policy needs a new nonce per page: proxy.ts
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "x-content-type-options", value: "nosniff" },
          { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
          { key: "x-frame-options", value: "DENY" },
          // browsers ignore this one on http (local development)
          { key: "strict-transport-security", value: "max-age=31536000" },
          { key: "permissions-policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
    ];
  },
};

export default config;
