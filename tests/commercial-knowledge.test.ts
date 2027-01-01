import { describe, expect, it } from "vitest";
import {
  buildGuidance, CLASSIFIED_EXAMPLES, classifySignal, CONTACT_KINDS, ENTITY_ROLES, EVAL_WEIGHTS, FALSE_POSITIVE_RULES,
  MANDATORY_CLUSTER_A_CRITERIA, PRODUCT_CATALOG, rankContacts, suggestProducts, type ClassifiedExample,
} from "@/modules/signals/commercial-knowledge";
import type { Kind } from "@/modules/signals/signal";

type Eval = { id: string; expected: ClassifiedExample["cluster"]; got: ClassifiedExample["cluster"]; reason: string; text: string };
function evaluate(examples: ClassifiedExample[]): { results: Eval[]; accuracy: number; byCluster: Record<string, { hit: number; total: number }> } {
  const results = examples.map((e) => {
    const { cluster, reason } = classifySignal(e);
    return { id: e.id, expected: e.cluster, got: cluster, reason, text: e.text };
  });
  const byCluster: Record<string, { hit: number; total: number }> = {};
  for (const r of results) {
    byCluster[r.expected] ??= { hit: 0, total: 0 };
    byCluster[r.expected].total++;
    if (r.got === r.expected) byCluster[r.expected].hit++;
  }
  const accuracy = results.filter((r) => r.got === r.expected).length / results.length;
  return { results, accuracy, byCluster };
}

/** 30 exemplos INÉDITOS: nunca usados em SCENARIOS/COMMERCIAL_NEED_WORDS/COMPETITOR_DOMAINS — testa generalização, não memorização. */
const UNSEEN: ClassifiedExample[] = ([
  { kind: "ad_lead", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: "Rede de farmácias Vida Plena pede cotação de 2000 kits de boas-vindas para nova filial." },
  { kind: "inbound", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: "Construtora Horizonte Azul preencheu formulário pedindo catálogo de brindes para clientes VIP." },
  { kind: "exhibiting", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 35,
    text: "Laboratório BioSaúde confirmado como expositor no congresso médico de março." },
  { kind: "public_purchase", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: -10,
    text: "Prefeitura de Vale Verde: edital de brindes institucionais com propostas encerradas na semana passada." },
  { kind: "public_purchase", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 45,
    text: "Secretaria de Turismo de Serra Alta publica edital para kits promocionais, propostas até o fim do mês que vem." },
  { kind: "fair", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 60,
    text: "Lista das 10 maiores feiras de tecnologia do Brasil em 2027." },
  { kind: "organizer", cluster: "descarte", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 30,
    text: "Instituto Conecta Eventos organiza a convenção anual do setor moveleiro." },
  { kind: "organizer", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 30,
    text: "Instituto Conecta Eventos abriu edital de patrocínio com cota de material promocional para expositores." },
  { kind: "sponsor", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 25,
    text: "Fintech PagaRápido é cotada como patrocinadora do hackathon regional." },
  { kind: "news", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: "Grupo Andarilho recebe prêmio de melhor empregador do setor." },
  { kind: "other", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, sourceUrl: "https://brindice.com.br/loja", occursInDays: null,
    text: "Brindice: a maior variedade de brindes personalizados do Brasil, compre já!" },
  { kind: "other", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Comentário em fórum: 'talvez a gente precise de uns brindes um dia desses'." },
  { kind: "inauguration", cluster: "B", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: 75,
    text: "Rede Mais Saúde planeja abrir nova clínica no próximo trimestre." },
  { kind: "expansion", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Grupo Passo Firme avalia expandir para mais cinco estados nos próximos anos." },
  { kind: "hiring", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Empresa TechNova abre 150 vagas para o novo centro de distribuição." },
  { kind: "franchise", cluster: "B", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: 70,
    text: "Rede Sabor Caseiro vai inaugurar três novas franquias no próximo trimestre." },
  { kind: "convention", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 25,
    text: "Associação Nacional de Contadores confirma convenção anual em abril, sem patrocínio aberto ainda." },
  { kind: "endomarketing", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Empresa Ponto Certo estuda um programa de engajamento interno para o próximo ano." },
  { kind: "enrollment", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Faculdade Novo Saber planeja abrir matrículas para o próximo semestre." },
  { kind: "anniversary", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 30,
    text: "Loja Arte & Lar completa 20 anos em fevereiro, comemoração confirmada em nota à imprensa." },
  { kind: "campaign", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Marca Vida Leve estuda lançar uma campanha de fim de ano." },
  { kind: "seasonal", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Comércio local se prepara para a Black Friday, sem fornecedor definido." },
  { kind: "launch", cluster: "B", factLevel: "hypothesis", hasSourceUrl: true, occursInDays: 20,
    text: "Startup FinanceJá confirma lançamento de novo produto em nota oficial, sem data de evento." },
  { kind: "partnership", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Empresas Alfa e Beta assinam memorando de intenção de parceria comercial." },
  { kind: "university", cluster: "C", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Universidade Porto Novo planeja kits para veteranos em data futura indefinida." },
  { kind: "repurchase", cluster: "B", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Cliente antigo Farmácia Bem Estar comentou que pode repetir o pedido do ano passado." },
  { kind: "referral", cluster: "B", factLevel: "hypothesis", hasSourceUrl: false, occursInDays: null,
    text: "Parceiro comercial indicou a Ótica Visão Clara como possível cliente." },
  { kind: "ad_lead", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: null,
    text: "Supermercados Economia Real solicita amostras de sacolas personalizadas com urgência." },
  { kind: "other", cluster: "descarte", factLevel: "confirmed", hasSourceUrl: true, sourceUrl: "https://giftcampaign.pt/home", occursInDays: null,
    text: "GiftCampaign: soluções completas em brindes corporativos para sua empresa." },
  { kind: "public_purchase", cluster: "A", factLevel: "confirmed", hasSourceUrl: true, occursInDays: 30,
    text: "Câmara Municipal de Porto Seguro abre licitação de brindes para eventos oficiais, propostas até o fim do mês." },
] as Omit<ClassifiedExample, "front" | "ambiguous" | "synthetic">[]).map((e, i) => ({
  ...e, id: `unseen-${i + 1}`, front: "explicit" as const, ambiguous: false, synthetic: true as const,
}));

describe("validação do mecanismo real de classificação (não o texto do prompt)", () => {
  it("roda os 105 exemplos da base de conhecimento pelo classificador real (priority/hasSufficientEvidence/detectDirectoryNoise/detectCompetitorNoise)", () => {
    const { accuracy, byCluster, results } = evaluate(CLASSIFIED_EXAMPLES);
    const misses = results.filter((r) => r.got !== r.expected);
     
    console.log(`[base de conhecimento] acerto geral: ${(accuracy * 100).toFixed(1)}% — por cluster: ${JSON.stringify(byCluster)}`);
    if (misses.length) console.log(`[base de conhecimento] erros: ${misses.map((m) => `${m.id}(${m.expected}->${m.got}:${m.reason})`).join(", ")}`);
    expect(accuracy).toBeGreaterThanOrEqual(0.9);
    // Precisão do cluster A é a prioridade: nenhum exemplo esperado como A pode sair do classificador como outra coisa.
    expect(byCluster.A?.hit).toBe(byCluster.A?.total);
  });

  it("generaliza para 30 exemplos inéditos (nunca vistos na base), provando que não é memorização", () => {
    const { accuracy, byCluster, results } = evaluate(UNSEEN);
    const misses = results.filter((r) => r.got !== r.expected);
     
    console.log(`[inéditos] acerto geral: ${(accuracy * 100).toFixed(1)}% — por cluster: ${JSON.stringify(byCluster)}`);
    if (misses.length) console.log(`[inéditos] erros: ${misses.map((m) => `${m.id}(${m.expected}->${m.got}:${m.reason}) — "${m.text}"`).join("; ")}`);
    expect(UNSEEN.length).toBeGreaterThanOrEqual(30);
    expect(accuracy).toBeGreaterThanOrEqual(0.75);
  });

  it("a base de conhecimento influencia de fato a classificação: mudar COMMERCIAL_NEED_WORDS muda o resultado", () => {
    const organizerSemEvidencia = { kind: "organizer" as Kind, factLevel: "hypothesis" as const, hasSourceUrl: true, occursInDays: 20, text: "Organizadora do evento X abriu uma chamada especial." };
    expect(classifySignal(organizerSemEvidencia).cluster).toBe("descarte"); // "chamada" sozinho não é palavra da lista
    const organizerComEvidencia = { ...organizerSemEvidencia, text: "Organizadora do evento X abriu chamada para fornecedor de brindes." };
    expect(classifySignal(organizerComEvidencia).cluster).not.toBe("descarte"); // agora bate uma palavra real da lista
  });

  it("concorrente conhecido (COMPETITOR_DOMAINS) é descartado mesmo com texto forte de demanda", () => {
    const disguised = { kind: "ad_lead" as Kind, factLevel: "confirmed" as const, hasSourceUrl: true,
      sourceUrl: "https://overbrindes.com.br/oferta", occursInDays: null, text: "Precisamos urgente de 1000 kits!" };
    expect(classifySignal(disguised).cluster).toBe("descarte");
  });
});

describe("base de conhecimento comercial", () => {
  it("tem pelo menos 100 exemplos classificados, todos marcados como sintéticos", () => {
    expect(CLASSIFIED_EXAMPLES.length).toBeGreaterThanOrEqual(100);
    expect(CLASSIFIED_EXAMPLES.every((e) => e.synthetic === true)).toBe(true);
  });

  it("cobre casos positivos (A), negativos (descarte) e ambíguos", () => {
    const clusters = new Set(CLASSIFIED_EXAMPLES.map((e) => e.cluster));
    expect(clusters.has("A")).toBe(true);
    expect(clusters.has("descarte")).toBe(true);
    expect(CLASSIFIED_EXAMPLES.some((e) => e.ambiguous)).toBe(true);
  });

  it("diferencia comprador, fornecedor/concorrente, expositor, patrocinador, organizador e diretório", () => {
    const roles = ENTITY_ROLES.map((r) => r.role);
    for (const r of ["comprador", "fornecedor/concorrente", "expositor/patrocinador", "organizador", "diretório/calendário genérico"]) {
      expect(roles).toContain(r);
    }
  });

  it("tem regras de exclusão de falso positivo e pesos de avaliação somando 100", () => {
    expect(FALSE_POSITIVE_RULES.length).toBeGreaterThan(0);
    expect(Object.values(EVAL_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("critérios obrigatórios de cluster A citam evidência, nunca contato", () => {
    const text = MANDATORY_CLUSTER_A_CRITERIA.join(" ").toLowerCase();
    expect(text).toContain("fonte");
    expect(text).toMatch(/contato.*não reduz|não reduz.*contato/);
  });

  it("buildGuidance gera um texto não vazio citando papéis e falsos positivos", () => {
    const g = buildGuidance();
    expect(g.length).toBeGreaterThan(100);
    expect(g).toContain("organizador");
    expect(g).toContain("concorrente");
  });

  it("buildGuidance mostra exemplos de pelo menos dois clusters diferentes, não só o primeiro bloco do array", () => {
    const g = buildGuidance();
    const amostra = g.slice(g.indexOf("Exemplos classificados"));
    const clusters = new Set(["A", "B", "C", "descarte"].filter((c) => amostra.includes(`/${c}]`)));
    expect(clusters.size).toBeGreaterThanOrEqual(2);
  });
  it("buildGuidance instrui a nunca trocar site:linkedin.com por outro domínio em silêncio", () => {
    // Pedido do dono (03/01/2027): consulta com site: deve devolver vazio, nunca substituir por outra fonte sem avisar.
    const g = buildGuidance().toLowerCase();
    expect(g).toContain("site:");
    expect(g).toMatch(/vazio|zero resultado/);
  });
  it("buildGuidance instrui que demanda explícita exige pedido literal de orçamento, não menção genérica", () => {
    // Pedido do dono: consulta de demanda explícita não significa que todo achado seja, de fato, um pedido de orçamento.
    const g = buildGuidance().toLowerCase();
    expect(g).toMatch(/pedido literal|pedido explícito|declaração da própria empresa/);
  });
});

describe("catálogo de referência (Ageu Brindes) e inteligência de abordagem — item 1 e 4 (03/01/2027)", () => {
  it("tem o catálogo amplo de categorias, como referência, nunca restritivo", () => {
    expect(PRODUCT_CATALOG.length).toBeGreaterThanOrEqual(10);
    expect(PRODUCT_CATALOG).toContain("Brindes ecológicos");
    expect(PRODUCT_CATALOG).toContain("Copos, canecas, garrafas e squeezes");
  });
  it("sugere produto conforme a ocasião (possibilidade, não condição para aceitar o lead)", () => {
    expect(suggestProducts("convention").join(" ")).toMatch(/kit|mochila|garrafa|caderno/i);
    expect(suggestProducts("fair").join(" ")).toMatch(/promocional|sacola|caneta|tecnológico/i);
    expect(suggestProducts("inauguration").join(" ")).toMatch(/visitante|funcionário|institucional/i);
  });
  it("todo kind tem alguma sugestão (fallback genérico), nunca lista vazia", () => {
    for (const k of ["news", "other", "partnership", "repurchase", "referral"] as const) {
      expect(suggestProducts(k).length).toBeGreaterThan(0);
    }
  });
});

describe("qualificação de contatos comerciais — item 5 (03/01/2027)", () => {
  it("diferencia contato direto, departamento, WhatsApp empresarial e canal de vendas (nunca confundidos)", () => {
    const kinds = CONTACT_KINDS.map((c) => c.kind);
    expect(kinds).toContain("direct_buyer");
    expect(kinds).toContain("department");
    expect(kinds).toContain("business_whatsapp");
    expect(kinds).toContain("sales_channel");
    expect(kinds).toContain("none");
    const salesChannel = CONTACT_KINDS.find((c) => c.kind === "sales_channel")!;
    expect(salesChannel.label.toLowerCase()).toContain("não é quem compra");
  });
  it("rankContacts prioriza contato direto do comprador sobre canal de vendas e contato não encontrado", () => {
    const ranked = rankContacts([
      { kind: "none" as const, value: null },
      { kind: "sales_channel" as const, value: "0800 vendas" },
      { kind: "direct_buyer" as const, value: "compras@empresa.com" },
    ]);
    expect(ranked[0].kind).toBe("direct_buyer");
    expect(ranked.at(-1)?.kind).toBe("none");
  });
});
