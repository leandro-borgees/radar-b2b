import { describe, expect, it, vi } from "vitest";
import { confirmOccasion, correctContactKind, discoverContacts, findContactChannels, isPressContact, isValidBrPhone,
  parseContactCandidates, targetedContactQueries } from "@/modules/signals/enrichment";
import type { SearchDeps } from "@/modules/intel/web-search";

describe("parseContactCandidates", () => {
  it("extrai e-mail, telefone e site de um texto livre, marcando tudo como não verificado", () => {
    const text = "O site oficial é https://www.exemplo.com.br. Contato comercial: contato@exemplo.com.br ou (11) 4002-8922.";
    const candidates = parseContactCandidates(text);
    expect(candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: "site", value: "https://www.exemplo.com.br", verified: false }),
      expect.objectContaining({ channel: "email", value: "contato@exemplo.com.br", verified: false }),
      expect.objectContaining({ channel: "phone", value: "(11) 4002-8922", verified: false }),
    ]));
  });

  it("não inventa nada quando o texto não traz nenhum canal", () => {
    expect(parseContactCandidates("Não encontrei nenhum canal de contato confiável para esta empresa.")).toEqual([]);
  });

  it("não duplica o mesmo valor citado mais de uma vez", () => {
    const text = "Ligue para (11) 4002-8922. Repetindo: (11) 4002-8922.";
    expect(parseContactCandidates(text)).toHaveLength(1);
  });

  it("nunca apresenta telefone inválido como canal utilizável (pedido do dono, 01/01/2027 — achado real na homologação)", () => {
    // "55 113154421" veio de verdade numa busca real: 9 dígitos depois do DDI, nem fixo (10) nem celular (11).
    expect(parseContactCandidates("Telefone: 55 113154421")).toEqual([]);
    expect(parseContactCandidates("Telefone: (11) 5770-3070")).toEqual(
      expect.arrayContaining([expect.objectContaining({ channel: "phone", value: "(11) 5770-3070" })]));
  });

  it("registra a URL de origem quando informada, null quando não há", () => {
    expect(parseContactCandidates("E-mail: a@b.com", "https://b.com/contato"))
      .toEqual([expect.objectContaining({ channel: "email", value: "a@b.com", sourceUrl: "https://b.com/contato" })]);
    expect(parseContactCandidates("E-mail: a@b.com")).toEqual([expect.objectContaining({ sourceUrl: null })]);
  });
});

describe("isValidBrPhone (pedido do dono, 01/01/2027)", () => {
  it("aceita fixo (10 dígitos) e celular (11 dígitos), com ou sem o código do país", () => {
    expect(isValidBrPhone("(11) 5770-3070")).toBe(true);
    expect(isValidBrPhone("(11) 95770-3070")).toBe(true);
    expect(isValidBrPhone("55 11 5770-3070")).toBe(true);
  });
  it("rejeita contagem de dígitos que não fecha um telefone BR válido", () => {
    expect(isValidBrPhone("55 113154421")).toBe(false); // achado real: 9 dígitos após o DDI, nem fixo nem celular
    expect(isValidBrPhone("123")).toBe(false);
  });
});

describe("isPressContact (pedido do dono, 01/01/2027 — achado real: fsb.com.br, golin.com)", () => {
  it("identifica e-mail de agência/assessoria de imprensa conhecida ou com a palavra no endereço", () => {
    expect(isPressContact("imprensa.prudential@fsb.com.br")).toBe(true);
    expect(isPressContact("prudential@golin.com")).toBe(true);
    expect(isPressContact("press@empresa.com")).toBe(true);
  });
  it("não marca um e-mail comercial comum como imprensa", () => {
    expect(isPressContact("compras@empresa.com.br")).toBe(false);
  });
});

describe("correctContactKind (pedido do dono, 01/01/2027)", () => {
  it("reclassifica e-mail de assessoria de imprensa como press, mesmo que a consulta mirasse outro departamento", () => {
    expect(correctContactKind({ channel: "email" as const, value: "prudential@golin.com", kind: "department" as const }))
      .toMatchObject({ kind: "press" });
  });
  it("rebaixa department para institutional quando o e-mail é de recepção genérica (info@, central@...)", () => {
    expect(correctContactKind({ channel: "email" as const, value: "central@tzviagens.com.br", kind: "department" as const }))
      .toMatchObject({ kind: "institutional" });
  });
  it("rebaixa department para institutional em qualquer telefone — nenhum telefone isolado prova chegar ao setor certo", () => {
    expect(correctContactKind({ channel: "phone" as const, value: "(11) 5770-3070", kind: "department" as const }))
      .toMatchObject({ kind: "institutional" });
  });
  it("não mexe em quem já não é department nem imprensa", () => {
    expect(correctContactKind({ channel: "email" as const, value: "diretoria@empresa.com", kind: "direct_buyer" as const }))
      .toMatchObject({ kind: "direct_buyer" });
  });
});

describe("findContactChannels", () => {
  it("relata claramente quando não há provedor de busca configurado, sem inventar canal", async () => {
    const result = await findContactChannels({ provider: "anthropic", model: "m", limit: 1000, used: async () => 0,
      record: async () => {}, reserve: async () => null, settle: async () => {} }, { name: "Empresa Exemplo" });
    expect(result).toHaveProperty("error");
  });

  it("devolve os candidatos extraídos do texto da busca quando o provedor responde", async () => {
    const claude = { beta: { messages: { stream: () => ({ finalMessage: async () => ({
      content: [{ type: "text", text: "Site oficial: https://www.exemplo.com.br", citations: [] }],
      usage: { input_tokens: 100, output_tokens: 20 },
      stop_reason: "end_turn",
    }) }) } } };
    const result = await findContactChannels({ provider: "anthropic", model: "claude-sonnet-5-6", limit: 1_000_000,
      used: async () => 0, record: async () => {}, reserve: async () => "r1", settle: async () => {}, claude: claude as never },
      { name: "Empresa Exemplo" });
    expect("candidates" in result && result.candidates).toEqual([
      expect.objectContaining({ channel: "site", value: "https://www.exemplo.com.br" }),
    ]);
  });
});

describe("targetedContactQueries (pedido do dono, 01/01/2027)", () => {
  it("mira o departamento mais provável pela ocasião antes do institucional genérico", () => {
    const queries = targetedContactQueries({ name: "Empresa X" }, "public_purchase");
    expect(queries[0]).toMatchObject({ kind: "department" });
    expect(queries[0].prompt).toContain("compras");
    expect(queries.at(-1)).toMatchObject({ kind: "institutional" }); // institucional é sempre o último recurso
  });

  it("sem departamento óbvio para o tipo, começa pelo canal de fornecedor, nunca pula direto pro institucional", () => {
    const queries = targetedContactQueries({ name: "Empresa X" }, "news");
    expect(queries[0]).toMatchObject({ kind: "supplier_channel" });
  });
});

function textDeps(text: string): SearchDeps {
  const claude = { beta: { messages: { stream: () => ({ finalMessage: async () => ({
    content: [{ type: "text", text, citations: [] }], usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: "end_turn",
  }) }) } } };
  return { provider: "anthropic", model: "claude-haiku-5-5", limit: 1_000_000, used: async () => 0,
    record: async () => {}, reserve: async () => "r1", settle: async () => {}, claude: claude as never };
}
const noProvider: SearchDeps = { provider: "anthropic", model: "m", limit: 1000, used: async () => 0,
  record: async () => {}, reserve: async () => null, settle: async () => {} }; // sem claude: provedor indisponível

describe("discoverContacts (pedido do dono, 01/01/2027)", () => {
  const company = { name: "Empresa X", kind: "public_purchase" as const, storedText: "" };

  it("extrai do texto já salvo sem nenhuma chamada de IA, quando já há um canal ali", async () => {
    const economy = vi.fn();
    const result = await discoverContacts({ economy: { ...noProvider, claude: economy as never }, standard: noProvider },
      { ...company, storedText: "Contato: compras@empresa-x.com.br" });
    expect(result).toMatchObject({ source: "stored", candidates: [expect.objectContaining({ channel: "email", value: "compras@empresa-x.com.br" })] });
    expect(economy).not.toHaveBeenCalled();
  });

  it("sem nada salvo, pesquisa no nível econômico primeiro e marca o kind pela consulta usada", async () => {
    const result = await discoverContacts({ economy: textDeps("Departamento de compras: compras@empresa-x.com.br"), standard: noProvider }, company);
    expect(result).toMatchObject({ source: "economy", candidates: [expect.objectContaining({ channel: "email", kind: "department" })] });
  });

  it("econômico vem vazio: escala uma única vez para o padrão, com a pergunta institucional", async () => {
    const result = await discoverContacts({ economy: textDeps("Não encontrei nenhum canal de contato confiável."), standard: textDeps("Telefone: (11) 4002-8922") }, company);
    expect(result).toMatchObject({ source: "standard", candidates: [expect.objectContaining({ channel: "phone", kind: "institutional" })] });
  });

  it("sem provedor algum configurado, relata erro claro, sem inventar canal", async () => {
    const result = await discoverContacts({ economy: noProvider, standard: noProvider }, company);
    expect(result).toHaveProperty("error");
  });
});

const signal = { companyName: "Empresa Exemplo", kind: "exhibiting", description: "Vai expor na feira X", occursOn: "2027-06-10", city: "São Paulo" };

describe("confirmOccasion", () => {
  it("relata claramente quando não há provedor de busca configurado, sem inventar confirmação", async () => {
    const result = await confirmOccasion({ provider: "anthropic", model: "m", limit: 1000, used: async () => 0,
      record: async () => {}, reserve: async () => null, settle: async () => {} }, signal);
    expect(result).toHaveProperty("error");
  });

  it("devolve o texto da IA cobrindo os pontos de confirmação, sem mudar nada no sinal", async () => {
    const claude = { beta: { messages: { stream: () => ({ finalMessage: async () => ({
      content: [{ type: "text", text: "Participação confirmada no site do evento; data bate com a fonte; identidade confirmada.", citations: [] }],
      usage: { input_tokens: 100, output_tokens: 20 },
      stop_reason: "end_turn",
    }) }) } } };
    const result = await confirmOccasion({ provider: "anthropic", model: "claude-sonnet-5-6", limit: 1_000_000,
      used: async () => 0, record: async () => {}, reserve: async () => "r1", settle: async () => {}, claude: claude as never }, signal);
    expect("summary" in result && result.summary).toContain("Participação confirmada");
  });

  it("extrai o bloco estruturado ao final, para permitir reclassificação automática, sem quebrar se faltar", async () => {
    const claude = { beta: { messages: { stream: () => ({ finalMessage: async () => ({
      content: [{ type: "text",
        text: 'Participação confirmada no site oficial do evento.\nCONFIRMACAO: {"occasionConfirmed":true,"occursOn":"2027-03-10","sourceUrl":"https://evento.com.br/patrocinadores"}',
        citations: [] }],
      usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: "end_turn",
    }) }) } } };
    const result = await confirmOccasion({ provider: "anthropic", model: "claude-sonnet-5-6", limit: 1_000_000,
      used: async () => 0, record: async () => {}, reserve: async () => "r1", settle: async () => {}, claude: claude as never }, signal);
    expect(result).toMatchObject({ occasionConfirmed: true, occursOn: "2027-03-10", sourceUrl: "https://evento.com.br/patrocinadores" });
    expect("summary" in result && result.summary).toContain("Participação confirmada");
    expect("summary" in result && result.summary).not.toContain("CONFIRMACAO:");
  });

  it("sem bloco estruturado (IA não seguiu o formato), não inventa confirmação", async () => {
    const claude = { beta: { messages: { stream: () => ({ finalMessage: async () => ({
      content: [{ type: "text", text: "Não encontrei nenhuma fonte oficial sobre isso.", citations: [] }],
      usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: "end_turn",
    }) }) } } };
    const result = await confirmOccasion({ provider: "anthropic", model: "claude-sonnet-5-6", limit: 1_000_000,
      used: async () => 0, record: async () => {}, reserve: async () => "r1", settle: async () => {}, claude: claude as never }, signal);
    expect("occasionConfirmed" in result ? result.occasionConfirmed : undefined).toBeUndefined();
  });
});
