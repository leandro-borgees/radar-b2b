/**
 * Os cinco materiais. Puros: só o que está no catálogo, nos kits, no calendário e na marca, mais
 * orientação prática redigida aqui. Sem dado de mercado, cliente, depoimento ou preço inventado.
 */
import { brl, date } from "@/lib/format";

export const TYPES = {
  gift_guide: "Guia de brindes corporativos",
  event_checklist: "Checklist de brindes para eventos",
  endomarketing_calendar: "Calendário de endomarketing",
  kit_catalog: "Catálogo de kits",
  budget_guide: "Guia de brindes por faixa de orçamento",
} as const;
export type MaterialType = keyof typeof TYPES;

export type Section = { heading: string; text?: string; items: string[] };
export type MaterialContent = { type: MaterialType; title: string; intro: string; sections: Section[]; notes: string[]; asOf: string;
  /** Caminhos no catálogo, congelados na geração: logo e foto por texto do item. */
  logo?: string; photos?: Record<string, string> };

export type PublicProduct = {
  name: string; description: string | null; material: string | null; min_quantity: number; category: string | null;
  engraving_types: string[]; tiers: { min_quantity: number; unit_price_cents: number }[]; photo?: string | null;
};
export type Source = {
  brand: { name: string; whatsapp: string | null; site: string; logo?: string | null };
  products: PublicProduct[];
  kits: { name: string; occasion: string; tier: string; items: { name: string; per_kit: number }[] }[];
  events: { name: string; year: number; month: number; starts_on: string | null; date_status: string; source_name?: string | null; source_url?: string | null }[];
  today: string;
};

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const TIER: Record<string, string> = { economy: "Econômico", intermediate: "Intermediário", premium: "Premium" };
const BANDS: [number, string][] = [
  [1000, "Até R$ 10 por unidade"], [2500, "Acima de R$ 10 até R$ 25"], [5000, "Acima de R$ 25 até R$ 50"],
  [10000, "Acima de R$ 50 até R$ 100"], [Infinity, "Acima de R$ 100"],
];
const need = (ok: unknown, message: string) => { if (!ok) throw new Error(message); };
const describe = (p: PublicProduct) => [p.name, p.material, `mínimo de ${p.min_quantity} un.`,
  p.engraving_types.length ? `personalização: ${p.engraving_types.join(", ")}` : null].filter(Boolean).join(" · ");
const byCategory = (products: PublicProduct[]): Section[] =>
  [...new Set(products.map((p) => p.category ?? "Outros itens"))].sort().map((c) => ({
    heading: c, items: products.filter((p) => (p.category ?? "Outros itens") === c).map(describe),
  }));

/** Uma linha por fonte, dizendo quais datas ela sustenta. */
function citations(events: Source["events"]) {
  const by = new Map<string, Set<string>>();
  for (const e of events) {
    const source = e.source_url?.startsWith("https://") && e.source_name ? `${e.source_name} · ${e.source_url}`
      : e.source_name?.startsWith("Regra de cálculo") ? e.source_name : null;
    if (source) by.set(source, (by.get(source) ?? new Set<string>()).add(e.name));
  }
  return [...by].slice(0, 10).map(([source, names]) => `Fonte de ${[...names].join(", ").slice(0, 400)}: ${source}`);
}

const BUILDERS: Record<MaterialType, (s: Source) => { intro: string; sections: Section[]; notes?: string[] }> = {
  gift_guide: (s) => {
    need(s.products.length, "Publique ao menos um produto no catálogo para gerar o guia.");
    return {
      intro: "Como escolher um brinde que será usado, e o que temos hoje no catálogo.",
      sections: [{
        heading: "Antes de escolher", items: [
          "Escreva o objetivo da ação em uma frase: apresentar a marca, agradecer, integrar ou premiar.",
          "Liste quem recebe e onde vai usar o item: mesa, deslocamento, obra, evento ao ar livre.",
          "Defina a quantidade com uma margem para visitantes e reposição.",
          "Conte o prazo de trás para frente: entrega, produção, aprovação da arte e orçamento.",
          "Peça a prova da arte antes de produzir e confira cores, textos e posição da gravação.",
        ],
      }, ...byCategory(s.products)],
    };
  },
  event_checklist: (s) => ({
    intro: "Uma lista para não deixar o brinde para a última hora.",
    sections: [
      { heading: "Planejamento", items: ["Confirme data, local e público esperado com quem organiza.", "Defina o responsável pelos brindes e o orçamento aprovado.", "Escolha o momento da entrega: credenciamento, estande, encerramento ou envio posterior."] },
      { heading: "Escolha e arte", items: ["Separe o logotipo em arquivo vetorial.", "Aprove a arte por escrito antes da produção.", "Confira quantidade, variações e tamanhos."] },
      { heading: "Produção e entrega", items: ["Combine a data de entrega com folga antes do evento.", "Informe endereço, horário de recebimento e quem assina.", "Confira uma amostra ao receber."] },
      { heading: "Depois do evento", items: ["Registre o que sobrou ou faltou.", "Anote as perguntas do público sobre o brinde.", "Marque quando voltar a planejar a próxima edição."] },
      ...(s.products.length ? [{ heading: "Itens do nosso catálogo para eventos", items: s.products.slice(0, 12).map(describe) }] : []),
    ],
  }),
  endomarketing_calendar: (s) => {
    const from = s.today.slice(0, 7);
    const events = s.events.map((e) => ({ ...e, key: (e.starts_on ?? `${e.year}-${String(e.month).padStart(2, "0")}`).slice(0, 10) }))
      .filter((e) => e.key.slice(0, 7) >= from && e.key.slice(0, 7) < `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`)
      .sort((a, b) => a.key.localeCompare(b.key));
    need(events.length, "Cadastre datas no calendário dos próximos 12 meses para gerar este material.");
    return {
      intro: "Datas dos próximos 12 meses para planejar ações com a equipe. Planeje cada uma com pelo menos dois meses de folga.",
      sections: [...new Set(events.map((e) => e.key.slice(0, 7)))].map((m) => ({
        heading: `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`,
        items: events.filter((e) => e.key.startsWith(m)).map((e) => e.starts_on
          ? `${e.name}: ${date(e.starts_on.slice(0, 10))}${e.date_status === "confirmed" ? "" : " (estimada)"}` : `${e.name}: dia a confirmar`),
      })),
      notes: ["SIPAT e datas internas variam por empresa: confirme com o seu time.",
        // Só fonte com endereço público: nomes internos ("Copiado de…") não vão para o material.
        ...citations(events)],
    };
  },
  kit_catalog: (s) => {
    need(s.kits.length, "Cadastre um kit ativo só com produtos publicados para gerar o catálogo.");
    return {
      intro: "Combinações de itens do nosso catálogo, por ocasião.",
      sections: s.kits.map((k) => ({
        heading: `${k.name} (${TIER[k.tier] ?? k.tier})`, text: `Ocasião: ${k.occasion}`,
        items: k.items.map((i) => `${i.per_kit} x ${i.name}`),
      })),
      notes: ["Composição sujeita à disponibilidade. Preço e prazo são confirmados na cotação."],
    };
  },
  budget_guide: (s) => {
    const priced = s.products.flatMap((p) => {
      // Preço da menor quantidade da tabela: é o que vale para o pedido mínimo anunciado.
      const tier = [...p.tiers].sort((a, b) => a.min_quantity - b.min_quantity)[0];
      return tier && tier.unit_price_cents > 0 ? [{ name: p.name, min: Math.max(tier.min_quantity, p.min_quantity), price: tier.unit_price_cents }] : [];
    }).sort((a, b) => a.price - b.price);
    need(priced.length, "Cadastre tabela de preço em ao menos um produto publicado para gerar o guia por orçamento.");
    return {
      intro: "Itens do catálogo agrupados pelo preço por unidade na menor quantidade tabelada.",
      sections: BANDS.map(([max, heading], i) => ({
        heading, items: priced.filter((p) => p.price <= max && p.price > (i ? BANDS[i - 1][0] : 0))
          .map((p) => `${p.name}: ${brl(p.price)} por unidade, a partir de ${p.min} un.`),
      })).filter((b) => b.items.length),
      notes: [`Preços de referência em ${date(s.today)}, sem frete. A cotação confirma valor, prazo e disponibilidade.`],
    };
  },
};

export function buildMaterial(type: MaterialType, source: Source): MaterialContent {
  const { intro, sections, notes = [] } = BUILDERS[type](source);
  const { name, whatsapp, site, logo } = source.brand;
  const photos: Record<string, string> = {};
  for (const item of sections.flatMap((s) => s.items)) {
    const product = source.products.find((p) => item === describe(p) || item.startsWith(`${p.name}: `) || item.endsWith(` x ${p.name}`));
    if (product?.photo) photos[item] = product.photo;
  }
  return {
    ...(logo ? { logo } : {}), ...(Object.keys(photos).length ? { photos } : {}),
    type, title: `${TYPES[type]} · ${name}`, intro, sections, asOf: source.today,
    notes: [...notes,
      // Fonte de todo item citado: o próprio catálogo, na data de referência.
      ...(type === "endomarketing_calendar" || (type === "event_checklist" && !source.products.length) ? [] : [`Fonte dos itens: catálogo publicado em ${site}, consultado em ${date(source.today)}.`]),
      `${name} · ${site}${whatsapp ? ` · WhatsApp ${whatsapp}` : ""}`, `Atualizado em ${date(source.today)}.`],
  };
}
