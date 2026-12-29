import type { NextConfig } from "next";

// Só o bucket público `catalog` passa pelo otimizador; o armazenamento privado nunca. Sem a variável, nada muda.
const storage = URL.canParse(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!) : null;

const nextConfig: NextConfig = {
  images: {
    // Cada envio tem nome próprio; um dia de cache limita quanto uma foto retirada ainda aparece.
    minimumCacheTTL: 86_400,
    remotePatterns: storage ? [new URL("/storage/v1/object/public/catalog/**", storage)] : [],
  },
  experimental: { serverActions: { bodySizeLimit: "5mb" }, proxyClientMaxBodySize: "5mb" },
  // Sem esta regra o Tailwind 4 não é processado e as telas saem sem estilo.
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } } },
};
export default nextConfig;
