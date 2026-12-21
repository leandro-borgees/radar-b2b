import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "5mb" }, proxyClientMaxBodySize: "5mb" },
  // Sem esta regra o Tailwind 4 não é processado e as telas saem sem estilo.
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
export default nextConfig;
