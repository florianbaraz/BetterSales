import type { NextConfig } from "next";

const fixtureIncludes = ["./fixtures/**/*"];

const nextConfig: NextConfig = {
  // Ship offline fixtures with research API lambdas (avoids ENOENT on Vercel).
  outputFileTracingIncludes: {
    "/api/research": fixtureIncludes,
    "/api/research/stream": fixtureIncludes,
  },
  // Shared `src/` library uses NodeNext-style `.js` import specifiers that
  // point at `.ts` sources. Map them for the Next/webpack bundler.
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
