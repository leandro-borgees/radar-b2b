import { describe, expect, it } from "vitest";
import type { AiDeps } from "@/modules/ai/client";
import { rankWithAi } from "@/modules/kits/ai-ranking";
import type { Evaluated, KitRequest } from "@/modules/kits/configure";

const option = (name: string, cents: number) => ({
  items: [{ product_id: name, per_kit: 1 }], perKitCents: cents, unknowns: [],
  option: { items: [{ description: name }], leadDays: 10, costCents: 987654, marginBps: 4321 },
}) as unknown as Evaluated;
const request = { purpose: "Integração", audience: "novos", quantity: 200 } as KitRequest;
const options = [option("Caneca", 1000), option("Mochila", 9000)];

function ai(ranking: { option: string; reason: string }[], sent: string[] = []): AiDeps {
  return { apiKey: "k", model: "m", limit: 1e6, used: async () => 0, record: async () => {},
    fetch: (async (_: unknown, init?: RequestInit) => {
      sent.push(String(init?.body));
      return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ ranking }) }] }] });
    }) as typeof fetch };
}

describe("opinião da IA sobre kits", () => {
  it("só reordena o que o motor calculou, sem enviar custo nem margem, e tira motivo com número", async () => {
    const sent: string[] = [];
    const r = await rankWithAi(ai([{ option: "2", reason: "Combina com o dia a dia." }, { option: "1", reason: "Custa R$ 5." }], sent), request, options);
    expect(r).toEqual({ ranking: [{ index: 1, reason: "Combina com o dia a dia." }, { index: 0, reason: "" }] });
    expect(sent[0]).toContain("Mochila");
    expect(sent[0]).not.toMatch(/987654|9\.876|4321|43,2/);
  });

  it("resposta com opção inventada, repetida ou faltando é descartada; sem IA também", async () => {
    for (const ranking of [[{ option: "3", reason: "" }, { option: "1", reason: "" }], [{ option: "1", reason: "" }, { option: "1", reason: "" }], [{ option: "1", reason: "" }]]) {
      expect(await rankWithAi(ai(ranking), request, options)).toHaveProperty("notice");
    }
    expect(await rankWithAi({ ...ai([]), apiKey: undefined }, request, options)).toHaveProperty("notice");
    expect(await rankWithAi(ai([]), request, options.slice(0, 1))).toHaveProperty("notice");
  });
});
