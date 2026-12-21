import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inspectUpload, isUploadPath, signUpload } from "@/modules/sales/direct-upload";
import { MB } from "@/modules/sales/files";

const ws = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const file = "33333333-3333-4333-8333-333333333333";

describe("envio direto", () => {
  it("só aceita caminhos gerados pelo servidor, do próprio workspace e dono", () => {
    expect(isUploadPath(`${ws}/art/${owner}/${file}.pdf`, ws, "art", owner)).toBe(true);
    expect(isUploadPath(`${ws}/quote-requests/${owner}/${file}.png`, ws, "quote-requests")).toBe(true);
    expect(isUploadPath(`${ws}/art/${owner}/${file}.pdf`, ws, "art", file)).toBe(false);
    expect(isUploadPath(`${ws}/art/../${ws}/art/${owner}/${file}.pdf`, ws, "art", owner)).toBe(false);
    expect(isUploadPath(`99999999-9999-4999-8999-999999999999/art/${owner}/${file}.pdf`, ws, "art", owner)).toBe(false);
    expect(isUploadPath(`${ws}/art/${owner}/${file}.svg`, ws, "art", owner)).toBe(false);
    expect(isUploadPath(`${ws}/art/${owner}/${file}.pdf`, "x", "art", owner)).toBe(false);
  });

  it("recusa tipo, tamanho zero e tamanho acima do limite antes de assinar", async () => {
    const createSignedUploadUrl = vi.fn(async () => ({ data: { token: "t" }, error: null }));
    const db = { storage: { from: () => ({ createSignedUploadUrl }) } } as unknown as SupabaseClient;
    const base = { workspaceId: ws, folder: "art", ownerId: owner, maxBytes: 25 * MB, allowed: ["application/pdf" as const] };
    expect(await signUpload(db, { ...base, type: "image/svg+xml", size: 10 })).toHaveProperty("error");
    expect(await signUpload(db, { ...base, type: "application/pdf", size: 0 })).toHaveProperty("error");
    expect(await signUpload(db, { ...base, type: "application/pdf", size: 26 * MB })).toHaveProperty("error");
    expect(createSignedUploadUrl).not.toHaveBeenCalled();
    const ok = await signUpload(db, { ...base, type: "application/pdf", size: MB });
    expect(ok).toMatchObject({ token: "t" });
    expect("path" in ok && isUploadPath(ok.path, ws, "art", owner)).toBe(true);
  });

  it("confere o tipo real do arquivo gravado e apaga o que não confere", async () => {
    const remove = vi.fn(async () => ({ error: null }));
    const make = () => ({
      storage: { from: () => ({ remove, createSignedUrl: async () => ({ data: { signedUrl: "https://x.supabase.co/o" }, error: null }) }) },
    }) as unknown as SupabaseClient & { head: number[]; total: number };
    const reply = (head: number[], total: number) => vi.stubGlobal("fetch", async () =>
      new Response(new Uint8Array(head), { status: 206, headers: { "content-range": `bytes 0-15/${total}` } }));
    const path = `${ws}/art/${owner}/${file}.pdf`;
    reply([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31], 2 * MB);
    expect(await inspectUpload(make(), path, 25 * MB)).toEqual({ mime: "application/pdf", size: 2 * MB });
    reply([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31], 30 * MB);
    expect(await inspectUpload(make(), path, 25 * MB)).toHaveProperty("error");
    reply([0x3c, 0x73, 0x76, 0x67], MB);
    expect(await inspectUpload(make(), path, 25 * MB)).toHaveProperty("error");
    expect(remove).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
