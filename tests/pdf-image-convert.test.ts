import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { materialPdf } from "@/modules/materials/assets";
import type { MaterialContent } from "@/modules/materials/templates";
import { convertImage, loadPdfImage, pdfImage } from "@/modules/sales/pdf-image";

const solid = (channels: 3 | 4, width = 40, height = 20) =>
  sharp({ create: { width, height, channels, background: { r: 200, g: 20, b: 20, alpha: 0.5 } } });

describe("conversão para o PDF", () => {
  it("WebP, PNG entrelaçado, PNG de 16 bits, GIF e TIFF entram", async () => {
    const files = {
      webp: await solid(3).webp().toBuffer(),
      interlaced: await solid(3).png({ progressive: true }).toBuffer(),
      deep: await solid(3).toColourspace("rgb16").png().toBuffer(),
      gif: await solid(3).gif().toBuffer(),
      tiff: await solid(3).tiff().toBuffer(),
    };
    for (const name of ["webp", "interlaced", "deep"] as const) expect(pdfImage(files[name]), name).toBeNull();
    for (const [name, file] of Object.entries(files)) expect(await loadPdfImage(file), name).toMatchObject({ width: 40, height: 20 });
  });

  it("mantém a transparência como máscara e reduz imagem grande", async () => {
    expect((await loadPdfImage(await solid(4).webp().toBuffer()))?.mask).toBeDefined();
    expect(await loadPdfImage(await solid(3, 3000, 1500).webp().toBuffer())).toMatchObject({ width: 1000, height: 500 });
  });

  it("recusa SVG, texto, arquivo quebrado e acima do limite de pixels", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    const broken = (await solid(3).webp().toBuffer()).subarray(0, 24);
    for (const bad of [svg, Buffer.from("oi"), broken]) expect(await loadPdfImage(bad)).toBeNull();
    expect(await convertImage(await solid(3, 4100, 4100).webp().toBuffer())).toBeNull();
    expect(await convertImage(Buffer.alloc(12_000_001, 0xff))).toBeNull();
  });

  it("o material avisa quando uma imagem fica de fora", async () => {
    const content: MaterialContent = { type: "gift_guide", title: "T", intro: "I", notes: [], asOf: "2027-01-01",
      sections: [{ heading: "H", items: ["a", "b"] }], photos: { a: "w/a.webp", b: "w/b.png" } };
    const ok = await solid(3).webp().toBuffer();
    const text = async (files: Record<string, Buffer>) => Buffer.from(await materialPdf({} as never, "w", content, async (p) => files[p] ?? null)).toString("latin1");
    const partial = await text({ "w/a.webp": ok });
    expect(partial).toContain("/Subtype /Image");
    expect(partial).toContain("Uma imagem n");
    expect(await text({ "w/a.webp": ok, "w/b.png": ok })).not.toContain("Uma imagem n");
  });
});
