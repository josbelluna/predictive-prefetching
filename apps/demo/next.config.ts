import type { NextConfig } from "next";

const ppServer = process.env.PP_SERVER_URL ?? "http://localhost:4321";

const config: NextConfig = {
  // A separate build for the browser replay (pp-bench), so it can run next to `pnpm start`.
  ...(process.env.PP_DEMO_DIST_DIR ? { distDir: process.env.PP_DEMO_DIST_DIR } : {}),
  // Proxy the SDK endpoints to pp-server so requests stay same-origin.
  async rewrites() {
    return [{ source: "/pp/:path*", destination: `${ppServer}/pp/:path*` }];
  },
};

export default config;
