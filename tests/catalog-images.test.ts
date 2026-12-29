import { afterEach, describe, expect, it, vi } from "vitest";

const config = async (url: string) => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  return (await import("../next.config")).default.images!;
};

describe("otimização das fotos do catálogo", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("só o bucket público catalog passa pelo otimizador", async () => {
    const images = await config("https://projeto.supabase.co");
    expect(images.remotePatterns).toHaveLength(1);
    expect(String(images.remotePatterns![0])).toBe("https://projeto.supabase.co/storage/v1/object/public/catalog/**");
    expect(images.minimumCacheTTL).toBe(86_400);
  });

  it("sem a variável a configuração não quebra e não libera nada", async () => {
    expect((await config("")).remotePatterns).toEqual([]);
  });
});
