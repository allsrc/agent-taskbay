import { readFileSync } from "node:fs";

// The console shows the running package version; it is read from package.json,
// so it is the same whether started from source or through `npx agent-taskbay`.
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/** @type {import("next").NextConfig} */
const nextConfig = {
  env: { NEXT_PUBLIC_APP_VERSION: version },
  poweredByHeader: false,
  // The web container image is built with A2A_BUILD_STANDALONE=1: Next.js then copies only the files the server needs into
  // .next/standalone, so the image carries no development tools. The npm package and `next start` use the normal output.
  ...(process.env.A2A_BUILD_STANDALONE === "1" ? { output: "standalone" } : {}),
  // The launcher and docs print 127.0.0.1 URLs; `next dev` otherwise blocks its own /_next assets for that host and the page never hydrates.
  allowedDevOrigins: ["127.0.0.1"],
  // Keep Node-only database drivers (including PGlite's WASM assets) and the cloud storage SDKs outside
  // the Server Components/Route Handler bundle. All database entry points run
  // in the Node.js runtime.
  serverExternalPackages: [
    "@aws-sdk/client-s3",
    "@azure/identity",
    "@azure/storage-blob",
    "@electric-sql/pglite",
    "@mikro-orm/migrations",
    "@mikro-orm/pglite",
    "@mikro-orm/postgresql",
  ],
  // Addresses that only point at another screen. A `redirect()` in their page would answer 200 and move on in the browser,
  // because `app/loading.tsx` has already started the response by then.
  async redirects() {
    return [
      { source: "/", destination: "/inbox", permanent: false },
      { source: "/approvals", destination: "/inbox?kind=approval&view=needs-input", permanent: false },
      { source: "/inbox/approvals/:id", destination: "/approvals/:id", permanent: false },
    ];
  },
  async headers() {
    const isProd = process.env.NODE_ENV === "production";
    const scriptSrc = isProd ? "'self' 'unsafe-inline'" : "'self' 'unsafe-inline' 'unsafe-eval'";
    const securityHeaders = [
      { key: "Content-Security-Policy", value: `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self'; font-src 'self' data:` },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ];
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
