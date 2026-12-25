import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const STATIC_SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
];

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { mcpServer: false },
  transpilePackages: ["@factory/core", "@factory/db", "@factory/driver", "@factory/events", "@factory/github", "@factory/pipeline", "@factory/sandbox", "@factory/sources", "@factory/testing"],
  // The Lens script and the driver bundle are read from disk at run time, where the build cannot see the import.
  outputFileTracingIncludes: { "/**": ["../../packages/driver/dist/**"] },
  headers: async () => [{ source: "/:path*", headers: STATIC_SECURITY_HEADERS }],
  redirects: async () => [
    { source: "/connect", destination: "/settings/harnesses", permanent: false },
    { source: "/members", destination: "/settings/members", permanent: false },
    { source: "/account", destination: "/settings/account", permanent: false },
  ],
};

export default withWorkflow(config);
