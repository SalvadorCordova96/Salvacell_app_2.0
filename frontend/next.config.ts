import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  distDir: process.env.SALVACEL_NEXT_DIST_DIR || ".next",
  async rewrites() {
    const backendPort = process.env.SALVACELL_BACKEND_PORT || "4531";
    return process.env.SALVACELL_ISOLATED_BACKEND === "1"
      ? [{ source: "/api/:path*", destination: `http://127.0.0.1:${backendPort}/api/:path*` }]
      : [];
  },
  experimental: {
    cpus: 2,
    optimizePackageImports: ["@heroui/react"],
  },
};

export default nextConfig;
