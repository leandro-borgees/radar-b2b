/**
 * Consultor de kits. Só escolhe combinações; preço, custo, margem e prazo saem de `kitOption`,
 * o mesmo cálculo das cotações. Nada de desconto automático nem de produto inventado.
 * Estoque, tamanho, embalagem e serviço vêm da migração 0043; o que não está cadastrado é "não informado".
 */
import { brl, date } from "@/lib/format";
import { isOption, kitOption, productOption, type Briefing, type Extras, type Kit, type Option } from "@/modules/sales/briefing";
import { money } from "@/modules/sales/pricing";
import { optionalCents } from "./enrich";
import { conflicts, kindOf, kitItems, unknowns, type CatalogProduct, type KitItem, type Rules } from "./rules";

export const ENGINE_VERSION = "kits-3";
export const MAX_ITEMS = 6;

export type KitRequest = {
  quantity: number; today: string; neededBy: string | null; rules: Rules; purpose: string; audience: string;
  budgetTotalCents: number | null; budgetUnitCents: number | null; categoryId: string | null;
  engraving: string; variant: string; size: number; extras: Extras;
  /** Embalagem e serviço pedidos para todas as opções (ids do catálogo). */
  addOns?: string[];
  /** Cidade ou região de entrega. Informativo: não muda preço, frete nem prazo. */
  deliveryPlace?: string;
};

/** Campos da tela -> pedido. Vazio = não informado; ilegível = erro. */
export function parseRequest(get: (name: string) => string, today: string, rules: Rules): KitRequest {
  const quantity = Number(get("quantity"));
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) throw new Error("Informe a quantidade de kits.");
  const size = Number(get("size") || 3);
  const addOns = [get("packaging_item"), get("service_item")].filter(Boolean);
  const deliveryPlace = get("delivery_place").trim().slice(0, 120);
  return {
    ...(addOns.length ? { addOns } : {}),
    ...(deliveryPlace ? { deliveryPlace } : {}),
    quantity, today, rules, neededBy: get("needed_by") || null, purpose: get("purpose").slice(0, 120), audience: get("audience").slice(0, 120),
    budgetTotalCents: optionalCents(get("budget_total"), "orçamento total"),
    budgetUnitCents: optionalCents(get("budget_unit"), "orçamento por kit"),
    categoryId: get("category") || null, engraving: get("engraving").trim(), variant: get("variant").trim(),
    size: Number.isInteger(size) && size >= 1 && size <= MAX_ITEMS ? size : 3,
    extras: {
      freightCents: money(get("freight"), "frete"), discountCents: 0,
      engravingCostCents: optionalCents(get("engraving_cost"), "custo de gravação"),
      packagingCostCents: optionalCents(get("packaging_cost"), "custo de embalagem"),
      freightCostCents: optionalCents(get("freight_cost"), "custo de frete"),
    },
  };
}

export type Evaluated = {
  items: KitItem[]; option: Option; perKitCents: number; overBudgetCents: number; notes: string[];
  /** O que não pode ser prometido ao cliente por falta de cadastro. */
  unknowns: string[];
  /** Critérios da classificação, com o que está cadastrado. Dado ausente não pontua. */
  criteria: string[];
  fit: number;
  quality: number | null;
};
export type Evaluation = { ok: true; value: Evaluated } | { ok: false; title: string; problems: string[] };

const briefingOf = (r: KitRequest): Briefing =>
  ({ quantity: r.quantity, today: r.today, neededBy: r.neededBy, rules: r.rules, extras: r.extras });

/** Uma configuração (itens por kit). Orçamento estourado não esconde a opção: informa quanto passa. */
export function evaluateKit(items: KitItem[], products: CatalogProduct[], r: KitRequest, title = "Sua configuração",
  occasion = ""): Evaluation {
  const no = (problems: string[]) => ({ ok: false as const, title, problems });
  if (!items.length || items.length > MAX_ITEMS) return no([`escolha de 1 a ${MAX_ITEMS} produtos`]);
  if (new Set(items.map((i) => i.product_id)).size !== items.length) return no(["o mesmo produto aparece duas vezes"]);
  const chosen = items.map((i) => products.find((p) => p.id === i.product_id));
  if (r.engraving && !chosen.some((p) => p?.engraving_types.includes(r.engraving))) return no([`nenhum item aceita a gravação "${r.engraving}"`]);
  let option;
  try {
    option = kitOption({ id: "cfg", name: title, occasion: r.purpose, tier: "intermediate", items, active: true }, products, briefingOf(r), "");
  } catch (e) {
    return no([(e as Error).message]);
  }
  if (!isOption(option)) return no(option.problems);
  if (r.neededBy && option.deliveryEstimate > r.neededBy) return no([`não chega até ${date(r.neededBy)} (previsão ${date(option.deliveryEstimate)})`]);
  const notes: string[] = [];
  // `kitOption` devolve os itens na ordem do kit; nome e preço não mudam (o piso de margem casa pelo nome).
  option.items = option.items.map((item, i) => {
    const p = chosen[i]!;
    const engraving = r.engraving && p.engraving_types.includes(r.engraving) ? r.engraving : "";
    if (r.engraving && !engraving) notes.push(`${p.name} não aceita "${r.engraving}"`);
    const variant = p.variants.some((v) => v.name === r.variant) ? r.variant : "";
    return { ...item, engraving, variant };
  });
  if (option.missingCosts.length) notes.push(`margem parcial: custo de ${option.missingCosts.join(", ")} não informado`);
  const perKitCents = Math.ceil(option.totalCents / r.quantity);
  const over = Math.max(0,
    r.budgetTotalCents === null ? 0 : option.totalCents - r.budgetTotalCents,
    r.budgetUnitCents === null ? 0 : option.totalCents - r.budgetUnitCents * r.quantity);
  const missing = unknowns(items, products, r.extras.packagingCostCents !== null);
  return { ok: true, value: { items, option, perKitCents, overBudgetCents: over, notes, unknowns: missing,
    ...classify(chosen as CatalogProduct[], r, occasion, option.marginBps) } };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Adequação ao pedido, qualidade e margem. Só dado cadastrado; prazo e compatibilidade já eliminaram antes. */
function classify(chosen: CatalogProduct[], r: KitRequest, occasion: string, marginBps: number) {
  const goods = chosen.filter((p) => kindOf(p) === "product");
  const criteria: string[] = [];
  let fit = 0;
  const share = (label: string, n: number) => {
    criteria.push(`${label}: ${n} de ${goods.length} item(ns)`);
    fit += goods.length ? n / goods.length : 0;
  };
  if (occasion && r.purpose && same(occasion, r.purpose)) {
    criteria.push(`ocasião cadastrada no kit: ${occasion}`);
    fit += 1;
  }
  if (r.engraving) share(`aceitam "${r.engraving}"`, goods.filter((p) => p.engraving_types.includes(r.engraving)).length);
  if (r.variant) share(`têm a variante "${r.variant}"`, goods.filter((p) => p.variants.some((v) => v.name === r.variant)).length);
  const grades = goods.flatMap((p) => p.supply?.quality_grade ?? []);
  const quality = goods.length && grades.length === goods.length ? grades.reduce((s, n) => s + n, 0) / grades.length : null;
  criteria.push(quality === null ? "qualidade: não informada" : `qualidade cadastrada: ${quality.toFixed(1).replace(".", ",")} de 5`);
  criteria.push(`margem: ${(marginBps / 100).toFixed(1).replace(".", ",")}%`);
  return { criteria, fit, quality };
}

/** Negativo = `a` vem antes. A qualidade só desempata quando todas as comparadas têm nota: falta de nota não penaliza. */
const rankingFor = (list: Evaluated[]) => {
  const graded = list.every((e) => e.quality !== null);
  return (a: Evaluated, b: Evaluated) =>
    b.fit - a.fit || (graded ? b.quality! - a.quality! : 0) || b.option.marginBps - a.option.marginBps;
};

/** Soma a embalagem e o serviço pedidos à parte, sem repetir o que já está nos itens. */
export const withAddOns = (items: KitItem[], addOns: string[] = []): KitItem[] => items.length
  ? [...items, ...addOns.filter((id) => !items.some((i) => i.product_id === id)).map((product_id) => ({ product_id, per_kit: 1 }))] : [];

const signature = (items: KitItem[]) => items.map((i) => `${i.product_id}x${i.per_kit}`).sort().join("|");

/**
 * Até três opções entre os kits salvos e composições de um produto por categoria (mais barato, do
 * meio e mais caro). Entram só as que atendem prazo e orçamento; a faixa é dada pelo total.
 */
export function buildOptions(products: CatalogProduct[], kits: Kit[], r: KitRequest) {
  const dropped: { title: string; problems: string[] }[] = [];
  const viable = products.flatMap((p) => {
    // Embalagem e serviço não são o presente: só entram quando pedidos.
    if (kindOf(p) !== "product") return [];
    if (r.categoryId && p.category_id !== r.categoryId) return [];
    const o = productOption(p, briefingOf({ ...r, extras: { ...r.extras, freightCents: 0 } }), "");
    if (!isOption(o)) dropped.push(o);
    else if (r.neededBy && o.deliveryEstimate > r.neededBy) {
      dropped.push({ title: p.name, problems: [`não chega até ${date(r.neededBy)} (previsão ${date(o.deliveryEstimate)})`] });
    } else return [{ p, total: o.totalCents }];
    return [];
  }).sort((a, b) => a.total - b.total || a.p.name.localeCompare(b.p.name));
  // Sem categoria escolhida, cada categoria é um lugar no kit; com ela, os lugares são produtos diferentes.
  const groups = new Map<string, typeof viable>();
  for (const v of viable) {
    const key = r.categoryId ? "única" : v.p.category_id ?? "sem categoria";
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const slots = [...groups.values()].sort((a, b) => a[0].total - b[0].total);
  const room = MAX_ITEMS - (r.addOns?.length ?? 0);
  const compose = (wanted: number) => [0, 0.5, 1].map((at) => {
    const size = Math.min(wanted, room);
    const picks = r.categoryId
      ? viable.slice(Math.round(at * Math.max(0, viable.length - size)), Math.round(at * Math.max(0, viable.length - size)) + size)
      : slots.slice(0, size).map((s) => s[Math.round(at * (s.length - 1))]);
    // Item que não combina com os já escolhidos dá lugar ao mais próximo (em preço) do mesmo lugar.
    for (let n = 1; n < picks.length; n++) {
      const before = picks.slice(0, n).map((v) => v.p.id);
      const ok = (v: (typeof viable)[number]) => !before.includes(v.p.id) && !conflicts([...before, v.p.id], products).length;
      if (ok(picks[n])) continue;
      const list = r.categoryId ? viable : slots[n];
      const from = list.indexOf(picks[n]);
      const next = list.filter(ok).sort((a, b) => Math.abs(list.indexOf(a) - from) - Math.abs(list.indexOf(b) - from))[0];
      if (next) picks[n] = next;
    }
    const accepts = (v: (typeof viable)[number]) => v.p.engraving_types.includes(r.engraving);
    // Com gravação pedida, ao menos um item precisa aceitá-la: troca o lugar da mesma categoria.
    if (r.engraving && picks.length && !picks.some(accepts)) {
      const list = viable.filter(accepts);
      const chosen = list[Math.round(at * (list.length - 1))];
      if (chosen) {
        const slot = picks.findIndex((v) => v.p.category_id === chosen.p.category_id);
        picks[slot < 0 ? picks.length - 1 : slot] = chosen;
      }
    }
    return withAddOns(picks.map((v) => ({ product_id: v.p.id, per_kit: 1 })), r.addOns);
  });

  const seen = new Set<string>(), excluded = [...dropped];
  const run = (list: { title: string; items: KitItem[]; occasion?: string }[]) => list.flatMap(({ title, items, occasion }) => {
    if (!items.length || seen.has(signature(items))) return [];
    seen.add(signature(items));
    const e = evaluateKit(items, products, r, title, occasion);
    if (e.ok) return [{ ...e.value, option: { ...e.value.option, title } }];
    excluded.push({ title: e.title, problems: e.problems });
    return [];
  });
  const saved = kits.filter((k) => k.active)
    .map((k) => ({ title: k.name, occasion: k.occasion, items: withAddOns(kitItems(k.items), r.addOns) }))
    .filter((k) => !r.categoryId || k.items.some((i) => products.find((p) => p.id === i.product_id)?.category_id === r.categoryId));
  let all = run([...saved, ...compose(r.size).map((items) => ({ title: "Composição do catálogo", items }))]);
  const notes: string[] = [];
  let fits = all.filter((o) => !o.overBudgetCents);
  // Não coube: tenta kits menores antes de desistir.
  for (let size = r.size - 1; !fits.length && size >= 1; size--) {
    const smaller = run(compose(size).map((items) => ({ title: `Kit reduzido (${size} item(ns))`, items })));
    all = [...all, ...smaller];
    fits = smaller.filter((o) => !o.overBudgetCents);
    if (fits.length) notes.push(`Com ${r.size} itens não cabe no orçamento: as opções abaixo têm ${size} item(ns).`);
  }
  fits.sort((a, b) => a.option.totalCents - b.option.totalCents || b.option.marginBps - a.option.marginBps);
  const n = fits.length;
  const picks: [number, string][] = n === 0 ? [] : n === 1 ? [[0, "Única elegível"]] : n === 2 ? [[0, "Econômica"], [1, "Premium"]]
    : [[0, "Econômica"], [middle(fits), "Intermediária"], [n - 1, "Premium"]];
  const options = picks.map(([i, label]) => ({ ...fits[i], label, recommended: false }));
  if (options.length > 1) [...options].sort(rankingFor(options))[0].recommended = true;
  options.forEach((o, i) => {
    if (i) o.notes.unshift(`${brl(o.perKitCents - options[0].perKitCents)} a mais por kit que a econômica`);
  });
  let alternatives: typeof all = [];
  if (!options.length) {
    alternatives = [...all].sort((a, b) => a.option.totalCents - b.option.totalCents).slice(0, 3);
    notes.push(alternatives.length
      ? `Nenhuma opção cabe no orçamento. O menor valor possível é ${brl(alternatives[0].perKitCents)} por kit (${brl(alternatives[0].option.totalCents)} no total). Não aplicamos desconto.`
      : "Nenhum produto do catálogo atende quantidade, prazo e dados comerciais. Veja os motivos e as pendências do catálogo.");
  } else if (n < 3) notes.push("Os dados do catálogo não sustentam três faixas diferentes.");
  return { options, alternatives, notes, excluded };
}

/** A intermediária é a melhor classificada entre as que não são a mais barata nem a mais cara; no empate, a do meio. */
function middle(fits: Evaluated[]) {
  const center = Math.floor((fits.length - 1) / 2);
  const ranking = rankingFor(fits);
  return fits.map((_, i) => i).slice(1, -1)
    .sort((a, b) => ranking(fits[a], fits[b]) || Math.abs(a - center) - Math.abs(b - center))[0];
}
