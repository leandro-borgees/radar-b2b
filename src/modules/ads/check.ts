/** Fiscal do anúncio antes de publicar ou reativar, e conferência do estado na plataforma depois. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { marginOutlook } from "@/modules/kits/margin-outlook";
import { discountClaims, finding } from "@/modules/quality/rules";
import { preflightContent, type Reviewer } from "@/modules/quality/preflight";
import { contentLines, type AdAdapter, type AdContent } from "./adapter";
import { googleSpecSchema, instagramSpecSchema, type Channel } from "./spec";

export function adText(channel: Channel, spec: unknown) {
  if (channel === "instagram") {
    const s = instagramSpecSchema.parse(spec);
    return [s.headline, s.primaryText, s.linkUrl, s.imageUrl].filter(Boolean).join("\n");
  }
  return googleSpecSchema.parse(spec).adGroups
    .flatMap((g) => [...g.headlines, ...g.descriptions, g.finalUrl, g.path1, g.path2]).filter(Boolean).join("\n");
}

/** O que o rascunho pede que esteja no anúncio; null = rascunho sem texto para comparar. */
export function expectedContent(channel: Channel, spec: unknown, imageHash?: string): AdContent | null {
  if (channel === "instagram") {
    const s = instagramSpecSchema.parse(spec);
    const lines = contentLines([["texto", s.primaryText], ["título", s.headline], ["destino", s.linkUrl]]);
    return s.primaryText ? { groups: { "": lines }, imageHash: imageHash || s.imageHash || undefined } : null;
  }
  const groups = Object.fromEntries(googleSpecSchema.parse(spec).adGroups.map((g) => [g.name.replace(/\s+/g, " ").trim(), contentLines([
    ...g.headlines.map((h): [string, string] => ["título", h]), ...g.descriptions.map((d): [string, string] => ["descrição", d]),
    ["destino", g.finalUrl], ["caminho 1", g.path1], ["caminho 2", g.path2],
  ])]));
  return Object.keys(groups).length ? { groups } : null;
}

function contentProblems(expected: AdContent, remote: AdContent) {
  const out: string[] = [];
  for (const group of new Set([...Object.keys(expected.groups), ...Object.keys(remote.groups)])) {
    const want = expected.groups[group] ?? [], have = remote.groups[group] ?? [];
    const diff = [...have.filter((l) => !want.includes(l)).map((l) => `a mais na plataforma ${l}`),
      ...want.filter((l) => !have.includes(l)).map((l) => `ausente na plataforma ${l}`)];
    if (diff.length) out.push(`${group ? `grupo ${group}, ` : ""}${diff[0]}${diff.length > 1 ? ` (e mais ${diff.length - 1})` : ""}`);
  }
  if (expected.imageHash && remote.imageHash && remote.imageHash !== expected.imageHash) out.push("imagem diferente da pedida");
  return out;
}

type Prices = { price_tiers: { unit_price_cents: number }[] | null; supplier_lead_days: number | null; art_days: number | null; personalization_days: number | null };

/** O anúncio não se liga a um produto: vale o que está em qualquer item do catálogo. Exige o cliente do servidor. */
export async function preflightAd(admin: SupabaseClient, ws: string, c: { id: string; channel: Channel; spec: unknown }, review?: Reviewer) {
  const { data, error } = await admin.from("product_commercials")
    .select("price_tiers,supplier_lead_days,art_days,personalization_days").eq("workspace_id", ws);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Prices[];
  const text = adText(c.channel, c.spec);
  // Desconto só passa com margem conhecida que o comporte; a origem da promessa continua conferida à parte.
  const claims = discountClaims(text);
  const margin = claims.length
    ? await marginOutlook(admin, ws, { slugs: [...text.matchAll(/\/produto\/([a-z0-9-]+)/g)].map((m) => m[1]) }) : null;
  // Sem percentual (ou valor em reais), basta haver folga conhecida; o fiscal ainda avisa se a promessa não tem origem.
  const refused = claims.find((d) => d.free || !margin!.maxDiscountBps || (d.bps ?? 0) > margin!.maxDiscountBps);
  return preflightContent(admin, ws, {
    channel: "ad", subjectId: c.id, text, review,
    findings: refused ? [finding("margem", "hard", `${refused.evidence}: ${margin!.label}`)] : [],
    backing: {
      amounts: rows.flatMap((r) => (r.price_tiers ?? []).map((t) => t.unit_price_cents)),
      texts: rows.flatMap((r) => [r.supplier_lead_days, r.art_days, r.personalization_days].filter((d) => d !== null).map((d) => `${d} dias`)),
    },
  });
}

export type PostCheck = {
  status: "conferido" | "divergente" | "nao_conferido"; detail: string; at: string;
  /** Situação e verba conferem; só o texto não pôde ser lido. */
  partial?: boolean; textUnread?: boolean; textDiverged?: boolean;
};

/**
 * Lê o estado na plataforma e compara situação e verba (o texto do anúncio remoto não é comparado).
 * `expected.status` nulo: só a verba, porque ativar no gerenciador é o caminho normal depois de criar.
 */
export async function postCheck(adapter: AdAdapter, target: { connectionId: string; externalId: string },
  expected: { status: "paused" | "active" | null; dailyBudgetCents: number; content?: AdContent | null },
  now = new Date()): Promise<PostCheck> {
  const at = now.toISOString();
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
  try {
    const remote = await adapter.read(target, { action: "pause", newDailyBudgetCents: null });
    const problems = [
      ...expected.status && remote.status !== expected.status ? [`situação na plataforma: ${remote.status === "active" ? "ativa" : "pausada"}`] : [],
      ...remote.budgetCents !== null && remote.budgetCents !== expected.dailyBudgetCents
        ? [`verba diária na plataforma: ${remote.budgetCents} centavos, pedida: ${expected.dailyBudgetCents}`] : [],
    ];
    // `content` ausente: quem chama não pediu a conferência do texto.
    let text: "igual" | "nao_conferido" | "diferente" | null = expected.content === undefined ? null : "nao_conferido";
    if (expected.content && adapter.content) {
      const found = await adapter.content(target).catch(() => null);
      if (found) {
        const diff = contentProblems(expected.content, found);
        text = diff.length ? "diferente" : "igual";
        problems.push(...diff);
      }
    }
    if (problems.length) {
      return { status: "divergente", detail: problems.join("; ").slice(0, 400), at, textDiverged: text === "diferente", textUnread: text === "nao_conferido" };
    }
    if (remote.budgetCents === null) return { status: "nao_conferido", detail: "A plataforma não informa a verba em vigor.", at };
    if (text === "nao_conferido") {
      return { status: "nao_conferido", detail: "Situação e verba conferem; texto do anúncio não conferido.", at, partial: true, textUnread: true };
    }
    return { status: "conferido", detail: text ? "Situação, verba e texto conferem." : "Situação e verba conferem.", at };
  } catch (e) {
    return { status: "nao_conferido", detail: why(e), at };
  }
}

/**
 * Resultado a gravar na campanha, ou null para manter o anterior. Sem leitura não se apaga uma
 * divergência; sem ler o texto, não se apaga uma divergência de texto.
 */
export function mergeCheck(previous: PostCheck | undefined, next: PostCheck): PostCheck | null {
  if (next.status === "nao_conferido") return next.partial && !previous?.textDiverged ? next : null;
  return next.textUnread && previous?.textDiverged ? { ...next, textDiverged: true } : next;
}

/** Divergência vira uma tarefa para o responsável e, com a 0048, um achado crítico no painel. */
export async function reportDivergence(admin: SupabaseClient, ws: string, campaignId: string, check: PostCheck) {
  if (check.status !== "divergente") return;
  const saved = await admin.from("quality_findings").insert({
    workspace_id: ws, channel: "ad", origin: "automated", subject_id: campaignId, content_hash: sha256(check.detail),
    result: "BLOQUEADO", severity: "hard", status: "open", findings: [finding("remoto", "hard", check.detail)],
  });
  if (saved.error && saved.error.code !== "23505") console.error("registro do fiscal", saved.error.message);
  const task = await admin.from("tasks").insert({
    workspace_id: ws, kind: "quality_review", title: "Anúncio diferente do pedido na plataforma: conferir no gerenciador",
    dedupe_key: `post-check:${campaignId}:${check.at.slice(0, 10)}`, due_at: check.at,
  });
  if (task.error && task.error.code !== "23505") throw new Error(task.error.message);
}
