import { describe, expect, it, vi } from "vitest";

vi.mock("@/modules/signals/enrichment", () => ({ confirmOccasion: vi.fn(), discoverContacts: vi.fn() }));
vi.mock("@/modules/signals/service", async (importOriginal) =>
  ({ ...(await importOriginal<object>()), reclassifyAfterConfirmation: vi.fn(), storeSignals: vi.fn(), previewContacts: vi.fn(),
    flagForReview: vi.fn(), dismissSignal: vi.fn() }));

import { confirmOccasion, discoverContacts } from "@/modules/signals/enrichment";
import { extractEventName, ingestLinkedInPost, interpretLinkedInPost, suggestEventAwareSearches, suggestLinkedInSearches, toLinkedInQuery } from "@/modules/signals/linkedin-discovery";
import { LIBRARY } from "@/modules/signals/prospecting-library";
import { dismissSignal, flagForReview, previewContacts, reclassifyAfterConfirmation, storeSignals } from "@/modules/signals/service";
import type { AiDeps } from "@/modules/ai/client";

const mockedStore = storeSignals as unknown as ReturnType<typeof vi.fn>;
const mockedConfirm = confirmOccasion as unknown as ReturnType<typeof vi.fn>;
const mockedReclassify = reclassifyAfterConfirmation as unknown as ReturnType<typeof vi.fn>;
const mockedDiscover = discoverContacts as unknown as ReturnType<typeof vi.fn>;
const mockedPreview = previewContacts as unknown as ReturnType<typeof vi.fn>;
const mockedFlag = flagForReview as unknown as ReturnType<typeof vi.fn>;
const mockedDismiss = dismissSignal as unknown as ReturnType<typeof vi.fn>;

describe("toLinkedInQuery", () => {
  it("tira o prefixo site:linkedin.com/posts, já que a busca acontece dentro da própria plataforma", () => {
    expect(toLinkedInQuery('site:linkedin.com/posts "vamos estar no estande" "{ano}"')).toBe('"vamos estar no estande" "{ano}"');
  });
  it("também tira site:linkedin.com sem /posts", () => {
    expect(toLinkedInQuery('site:linkedin.com "convenção de vendas"')).toBe('"convenção de vendas"');
  });
});

describe("suggestLinkedInSearches (pedido do dono, 01/01/2027)", () => {
  it("só sugere termos que já miram o LinkedIn na biblioteca, sem nenhum site: na query sugerida", () => {
    const suggestions = suggestLinkedInSearches({ budget: 5 }, "2027-01-01");
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.length).toBeLessThanOrEqual(5);
    for (const s of suggestions) {
      expect(s.term.template).toContain("site:linkedin.com");
      expect(s.query).not.toContain("site:linkedin.com");
    }
  });
  it("nunca sugere mais do que existe de termos direcionados ao LinkedIn na biblioteca", () => {
    const totalLinkedIn = LIBRARY.filter((t) => t.template.includes("site:linkedin.com")).length;
    const suggestions = suggestLinkedInSearches({ budget: 999 }, "2027-01-01");
    expect(suggestions).toHaveLength(totalLinkedIn);
  });

  it("anexa reformulações (mais curtas/naturais) quando a consulta original é longa — pedido do dono, 03/01/2027", () => {
    const suggestions = suggestLinkedInSearches({ budget: 999 }, "2027-01-01");
    const verbose = suggestions.find((s) => s.query.split(/\s+/).length >= 5);
    expect(verbose).toBeDefined();
    expect(verbose!.alternatives.length).toBeGreaterThan(0);
    for (const alt of verbose!.alternatives) {
      expect(alt.termId).toBe(verbose!.term.id);
      expect(alt.label).not.toBe("original");
    }
  });

  it("não anexa reformulação quando a consulta já é curta", () => {
    const suggestions = suggestLinkedInSearches({ budget: 999 }, "2027-01-01");
    const short = suggestions.find((s) => s.query.split(/\s+/).length <= 2);
    expect(short).toBeDefined();
    expect(short!.alternatives).toEqual([]);
  });
});

function fakeAiDeps(json: string): AiDeps {
  return {
    provider: "anthropic", apiKey: "k", model: "claude-sonnet-5-6", limit: 1_000_000, fetch: fetch, used: async () => 0, record: async () => {},
    reserve: async () => "r1", settle: async () => {},
    claude: { beta: { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: json }],
      usage: { input_tokens: 100, output_tokens: 50 } }) } } } as never,
  };
}

describe("extractEventName/suggestEventAwareSearches (estratégia F, evolução da inteligência LinkedIn)", () => {
  it("acha sigla/nome próprio seguido do ano, no mesmo padrão dos posts reais já importados", () => {
    expect(extractEventName("ID SAFETY tem presença confirmada na PROTEMINAS 2027 - Feira Brasil de Segurança")).toBe("PROTEMINAS 2027");
    expect(extractEventName("A Cobreflex anunciou que é patrocinadora do Ranking INTEC 2027")).toBe("Ranking INTEC 2027");
  });
  it("nunca inventa nome de evento quando o padrão não aparece no texto", () => {
    expect(extractEventName("Vamos inaugurar nossa nova loja em breve")).toBeNull();
  });
  it("sugere pesquisas específicas (patrocinador/expositor/estande) sobre evento futuro já conhecido, nunca repete o nome do evento sozinho", () => {
    const suggestions = suggestEventAwareSearches([
      { companyName: "ID SAFETY", kind: "exhibiting", description: "ID SAFETY confirmou presença na PROTEMINAS 2027", evidence: null },
    ]);
    expect(suggestions.length).toBe(3);
    for (const s of suggestions) {
      expect(s.query).toContain("PROTEMINAS 2027");
      expect(s.query).toMatch(/patrocinador|expositor|estande/);
    }
  });
  it("nunca duplica o mesmo evento achado em mais de um sinal", () => {
    const suggestions = suggestEventAwareSearches([
      { companyName: "A", kind: "exhibiting", description: "presença na PROTEMINAS 2027", evidence: null },
      { companyName: "B", kind: "sponsor", description: "patrocínio da PROTEMINAS 2027", evidence: null },
    ]);
    expect(suggestions.length).toBe(3);
  });
});

describe("interpretLinkedInPost", () => {
  it("extrai um fato comercial do texto do post usando o mesmo esquema da busca na web", async () => {
    const json = JSON.stringify({ kind: "convention", companyName: "Empresa X", description: "Convenção de vendas 2027",
      occursOn: "2027-03-10", city: "São Paulo", evidence: "post do gerente de marketing", factLevel: "confirmed", score: 70 });
    const result = await interpretLinkedInPost(fakeAiDeps(json), { url: "https://linkedin.com/posts/1", text: "Texto longo o suficiente do post do LinkedIn sobre a convenção." }, "2027-01-01");
    expect(result).toMatchObject({ candidate: { companyName: "Empresa X", kind: "convention", sourceUrl: "https://linkedin.com/posts/1" } });
  });

  it("recusa texto curto demais, sem gastar nenhuma chamada de IA", async () => {
    const ai = vi.fn();
    const result = await interpretLinkedInPost({ ...fakeAiDeps(""), claude: ai as never }, { url: "https://linkedin.com/posts/1", text: "curto" }, "2027-01-01");
    expect(result).toHaveProperty("error");
    expect(ai).not.toHaveBeenCalled();
  });

  it("relata erro claro quando a IA não devolve um fato válido, sem inventar candidato", async () => {
    const result = await interpretLinkedInPost(fakeAiDeps("não é json"), { url: "https://linkedin.com/posts/1", text: "Texto longo o suficiente mas a resposta da IA virá quebrada de propósito." }, "2027-01-01");
    expect(result).toHaveProperty("error");
  });

  it("nunca registra o nome do evento como companyName: usa a empresa responsável, separando eventName (pedido do dono, 01/01/2027, refinamento)", async () => {
    const json = JSON.stringify({ kind: "organizer", companyName: "Senior Sistemas", eventName: "Senior Experience",
      description: "Evento anual da Senior Sistemas", occursOn: "2027-03-18", city: "São Paulo",
      evidence: "nosso evento Senior Experience", factLevel: "confirmed", score: 60, buyerAmbiguous: false, occasionStatus: "future" });
    const result = await interpretLinkedInPost(fakeAiDeps(json),
      { url: "https://linkedin.com/posts/2", text: "Texto longo o suficiente contando como surgiu o nosso evento Senior Experience." }, "2027-01-01");
    if ("error" in result || "ambiguousBuyer" in result || "occasionConcluded" in result) throw new Error("esperava candidato normal");
    expect(result.candidate.companyName).toBe("Senior Sistemas");
    expect(result.eventName).toBe("Senior Experience");
    expect(result.occasionStatus).toBe("future");
  });

  it("sinaliza pendência de comprador ambíguo em vez de inventar a associação (ex.: fornecedor citado x compradora real)", async () => {
    const json = JSON.stringify({ kind: "other", companyName: "RARUS", eventName: null,
      description: "Indicação de fornecedor de kit de onboarding", occursOn: null, city: null,
      evidence: "tivemos uma ótima experiência aqui na RARUS com a Unity Brindes", factLevel: "hypothesis", score: null,
      buyerAmbiguous: true, occasionStatus: "unknown" });
    const result = await interpretLinkedInPost(fakeAiDeps(json),
      { url: "https://linkedin.com/posts/3", text: "Texto longo o suficiente sobre indicação de fornecedor de brindes para a RARUS." }, "2027-01-01");
    if (!("ambiguousBuyer" in result)) throw new Error("esperava ambiguousBuyer");
    expect(result.ambiguousBuyer).toBe(true);
    expect(result.details).toMatch(/RARUS/);
  });

  it("não presume demanda em aberto quando a ocasião já estava concluída na data da publicação (ex.: inauguração já realizada)", async () => {
    const json = JSON.stringify({ kind: "inauguration", companyName: "Mercedes-Benz / Divena", eventName: null,
      description: "Celebração de inauguração de loja e fábrica", occursOn: null, city: "Itapevi",
      evidence: "agora estamos realizando nosso primeiro projeto", factLevel: "confirmed", score: 60,
      buyerAmbiguous: false, explicitlyConcluded: true });
    const result = await interpretLinkedInPost(fakeAiDeps(json),
      { url: "https://linkedin.com/posts/4", text: "Texto longo o suficiente sobre a inauguração já em andamento da loja.", postedOn: "2026-12-11" },
      "2027-01-01");
    if (!("occasionConcluded" in result)) throw new Error("esperava occasionConcluded");
    expect(result.occasionConcluded).toBe(true);
  });

  it("calcula a data a partir da publicação, não de hoje, para expressão relativa (correção de inteligência temporal, 01/01/2027)", async () => {
    const json = JSON.stringify({ kind: "inauguration", companyName: "Empresa Z", eventName: null,
      description: "Vamos inaugurar nossa nova loja", occursOn: null, city: null,
      evidence: "vamos inaugurar nossa nova loja na próxima semana", factLevel: "hypothesis", score: 50,
      buyerAmbiguous: false, relativeOffsetUnit: "week", relativeOffsetAmount: 1 });
    const result = await interpretLinkedInPost(fakeAiDeps(json),
      { url: "https://linkedin.com/posts/5", text: "Texto longo o suficiente sobre a inauguração da nova loja na próxima semana.", postedOn: "2026-12-10" },
      "2027-01-01");
    if ("error" in result || "ambiguousBuyer" in result || "occasionConcluded" in result) throw new Error("esperava candidato normal");
    expect(result.occasionStatus).toBe("needs_reconfirmation");
    expect(result.candidate.factLevel).toBe("hypothesis");
  });

  it("identifica a expositora citada, não a organizadora que postou, quando o post é da feira anunciando terceiro (regressão, homologação 03/01/2027)", async () => {
    const json = JSON.stringify({ kind: "exhibiting", companyName: "ID SAFETY", eventName: "PROTEMINAS 2027",
      description: "ID SAFETY confirmou presença na feira de segurança do trabalho", occursOn: "2027-10-05", city: "Belo Horizonte",
      evidence: "ID SAFETY tem presença confirmada na PROTEMINAS 2027", factLevel: "confirmed", score: 70, buyerAmbiguous: false });
    const result = await interpretLinkedInPost(fakeAiDeps(json),
      { url: "https://linkedin.com/posts/6", text: "Texto longo o suficiente: ID SAFETY tem presença confirmada na PROTEMINAS 2027, feira de segurança do trabalho.",
        postedOn: "2026-12-11" }, "2027-01-01");
    if ("error" in result || "ambiguousBuyer" in result || "occasionConcluded" in result) throw new Error("esperava candidato normal");
    expect(result.candidate.companyName).toBe("ID SAFETY");
    expect(result.eventName).toBe("PROTEMINAS 2027");
  });
});

/** Fake mínimo só do que ingestLinkedInPost lê de volta (select().eq().eq().order().limit().maybeSingle()). */
function fakeDbRow(row: Record<string, unknown> | null) {
  const chain = { maybeSingle: async () => ({ data: row, error: null }) };
  const withLimit = { limit: () => chain };
  const withOrder = { order: () => withLimit };
  const withEq2 = { eq: () => withOrder };
  const withEq1 = { eq: () => withEq2 };
  return { from: () => ({ select: () => withEq1 }) } as never;
}

describe("ingestLinkedInPost (pedido do dono, 01/01/2027) — reaproveita todo o pipeline comercial existente", () => {
  const post = { url: "https://linkedin.com/posts/1", text: "Texto longo o suficiente do post do LinkedIn sobre a convenção de vendas da empresa." };
  const deps = { db: {} as never, workspaceId: "w1", userId: null, ai: fakeAiDeps(""), economy: {} as never, standard: {} as never };

  it("interpreta, salva (storeSignals já classifica/consolida), investiga e enriquece — tudo reaproveitado", async () => {
    const json = JSON.stringify({ kind: "convention", companyName: "Empresa X", description: "Convenção de vendas 2027",
      occursOn: "2027-03-10", city: "São Paulo", evidence: "post do gerente de marketing", factLevel: "hypothesis", score: 70 });
    mockedStore.mockReset().mockResolvedValue({ added: 1, review: 0, consolidated: 0 });
    const db = fakeDbRow({ id: "s1", kind: "convention", company_name: "Empresa X", company_domain: null,
      city: "São Paulo", description: "Convenção de vendas 2027", evidence: "post do gerente de marketing", fact_level: "hypothesis" });
    mockedConfirm.mockReset().mockResolvedValue({ summary: "confirmado", occasionConfirmed: true });
    mockedReclassify.mockReset().mockResolvedValue({ reclassified: true });
    mockedDiscover.mockReset().mockResolvedValue({ candidates: [{ channel: "email", value: "a@x.com", verified: false, kind: "department" }], source: "economy" });
    mockedPreview.mockReset();

    const outcome = await ingestLinkedInPost({ ...deps, db, ai: fakeAiDeps(json) }, post, "2027-01-01");
    if ("error" in outcome || "pending" in outcome) throw new Error("esperava sucesso");
    expect(mockedStore).toHaveBeenCalledTimes(1);
    expect(outcome.investigation).toMatchObject({ attempted: true, confirmed: true, reclassified: true });
    expect(outcome.enrichment).toMatchObject({ attempted: true, found: 1 });
    expect(mockedPreview).toHaveBeenCalledTimes(1);
  });

  it("não investiga nem enriquece quando storeSignals não salvou nada novo (duplicidade consolidada)", async () => {
    const json = JSON.stringify({ kind: "convention", companyName: "Empresa X", description: "Convenção de vendas 2027",
      occursOn: "2027-03-10", city: "São Paulo", evidence: "e", factLevel: "confirmed", score: 70 });
    mockedStore.mockReset().mockResolvedValue({ added: 0, review: 0, consolidated: 1 });
    mockedConfirm.mockReset();
    mockedDiscover.mockReset();
    const outcome = await ingestLinkedInPost({ ...deps, ai: fakeAiDeps(json) }, post, "2027-01-01");
    if ("error" in outcome || "pending" in outcome) throw new Error("esperava sucesso");
    expect(outcome.investigation).toEqual({ attempted: false });
    expect(outcome.enrichment).toEqual({ attempted: false });
    expect(mockedConfirm).not.toHaveBeenCalled();
    expect(mockedDiscover).not.toHaveBeenCalled();
  });

  it("sinaliza comprador ambíguo como needs_review em /sinais, sem gastar investigação/enriquecimento (auditoria 03/01/2027: antes ficava só no console)", async () => {
    const json = JSON.stringify({ kind: "other", companyName: "RARUS", eventName: null,
      description: "Indicação de fornecedor", occursOn: null, city: null, evidence: "e", factLevel: "hypothesis", score: null,
      buyerAmbiguous: true, occasionStatus: "unknown" });
    mockedStore.mockReset().mockResolvedValue({ added: 1, review: 0, consolidated: 0 });
    mockedConfirm.mockReset(); mockedDiscover.mockReset();
    mockedFlag.mockReset().mockResolvedValue(true); mockedDismiss.mockReset();
    const db = fakeDbRow({ id: "s-pending-1" });
    const outcome = await ingestLinkedInPost({ ...deps, db, ai: fakeAiDeps(json) }, post, "2027-01-01");
    if (!("pending" in outcome)) throw new Error("esperava pending");
    expect(outcome.pending).toBe("ambiguous_buyer");
    expect(outcome.flagged).toBe(true);
    expect(mockedStore).toHaveBeenCalledTimes(1);
    expect(mockedFlag).toHaveBeenCalledWith(db, "w1", "s-pending-1", null);
    expect(mockedDismiss).not.toHaveBeenCalled();
    expect(mockedConfirm).not.toHaveBeenCalled();
    expect(mockedDiscover).not.toHaveBeenCalled();
  });

  it("descarta (dismissed) ocasião concluída sem nenhuma evidência de compra de brinde/kit/presente (casos reais: Honda Samurai, Mercedes-Benz/Divena — seção 11, 03/01/2027)", async () => {
    const json = JSON.stringify({ kind: "inauguration", companyName: "Empresa Y", eventName: null,
      description: "Inauguração já em andamento", occursOn: null, city: null, evidence: "e", factLevel: "confirmed", score: 50,
      buyerAmbiguous: false, explicitlyConcluded: true });
    mockedStore.mockReset().mockResolvedValue({ added: 1, review: 0, consolidated: 0 });
    mockedFlag.mockReset(); mockedDismiss.mockReset().mockResolvedValue(true);
    const db = fakeDbRow({ id: "s-pending-2" });
    const outcome = await ingestLinkedInPost({ ...deps, db, ai: fakeAiDeps(json) }, post, "2027-01-01");
    if (!("pending" in outcome)) throw new Error("esperava pending");
    expect(outcome.pending).toBe("occasion_concluded");
    expect(outcome.flagged).toBe(true);
    expect(mockedDismiss).toHaveBeenCalledWith(db, "w1", "s-pending-2", outcome.details, null);
    expect(mockedFlag).not.toHaveBeenCalled();
  });

  it("mantém em needs_review (nunca dismissed) ocasião concluída COM evidência real de compra de brinde/presente (caso real: Grupo Lins Ferrão — seção 1, 03/01/2027)", async () => {
    const json = JSON.stringify({ kind: "endomarketing", companyName: "Grupo Lins Ferrão", eventName: null,
      description: "A empresa presenteou os colaboradores no final de ano", occursOn: null, city: null,
      evidence: "a lancheira que presenteamos nossos colaboradores", factLevel: "confirmed", score: 50,
      buyerAmbiguous: false, explicitlyConcluded: true });
    mockedStore.mockReset().mockResolvedValue({ added: 1, review: 0, consolidated: 0 });
    mockedFlag.mockReset().mockResolvedValue(true); mockedDismiss.mockReset();
    const db = fakeDbRow({ id: "s-pending-3" });
    const outcome = await ingestLinkedInPost({ ...deps, db, ai: fakeAiDeps(json) }, post, "2027-01-01");
    if (!("pending" in outcome)) throw new Error("esperava pending");
    expect(outcome.pending).toBe("occasion_concluded");
    expect(outcome.flagged).toBe(true);
    expect(mockedFlag).toHaveBeenCalledWith(db, "w1", "s-pending-3", null, expect.stringContaining(outcome.details));
    expect(mockedDismiss).not.toHaveBeenCalled();
  });

  it("descarta automaticamente site de concorrente (mesma regra da prospecção autônoma), sem salvar nem gastar enriquecimento", async () => {
    const json = JSON.stringify({ kind: "other", companyName: "Cote Brindes", description: "Vai expor na feira X",
      occursOn: null, city: null, evidence: "e", factLevel: "confirmed", score: 50 });
    const outcome = await ingestLinkedInPost({ ...deps, ai: fakeAiDeps(json) },
      { url: "https://www.cotebrindes.com.br/catalogo", text: "Texto longo o suficiente sobre a feira de brindes corporativos." }, "2027-01-01");
    if ("error" in outcome || "pending" in outcome) throw new Error("esperava sucesso");
    expect(outcome.stored).toEqual({ dismissedNoise: true });
    expect(mockedStore).not.toHaveBeenCalled();
  });
});
