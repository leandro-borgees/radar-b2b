/** Fiscal do anúncio antes de publicar ou reativar, e conferência do estado na plataforma depois. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { finding } from "@/modules/quality/rules";
import { preflightContent, type Reviewer } from "@/modules/quality/preflight";
import type { AdAdapter } from "./adapter";
import { googleSpecSchema, instagramSpecSchema, type Channel } from "./spec";

export function adText(channel: Channel, spec: unknown) {
  if (channel === "instagram") {
    const s = instagramSpecSchema.parse(spec);
    return [s.headline, s.primaryText, s.linkUrl, s.imageUrl].filter(Boolean).join("\n");
  }
  return googleSpecSchema.parse(spec).adGroups
    .flatMap((g) => [...g.headlines, ...g.descriptions, g.finalUrl, g.path1, g.path2]).filter(Boolean).join("\n");
}

type Prices = { price_tiers: { unit_price_cents: number }[] | null; supplier_lead_days: number | null; art_days: number | null; personalization_days: number | null };

/** O anúncio não se liga a um produto: vale o que está em qualquer item do catálogo. Exige o cliente do servidor. */
export async function preflightAd(admin: SupabaseClient, ws: string, c: { id: string; channel: Channel; spec: unknown }, review?: Reviewer) {
  const { data, error } = await admin.from("product_commercials")
    .select("price_tiers,supplier_lead_days,art_days,personalization_days").eq("workspace_id", ws);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Prices[];
  return preflightContent(admin, ws, {
    channel: "ad", subjectId: c.id, text: adText(c.channel, c.spec), review,
    backing: {
      amounts: rows.flatMap((r) => (r.price_tiers ?? []).map((t) => t.unit_price_cents)),
      texts: rows.flatMap((r) => [r.supplier_lead_days, r.art_days, r.personalization_days].filter((d) => d !== null).map((d) => `${d} dias`)),
    },
  });
}

export type PostCheck = { status: "conferido" | "divergente" | "nao_conferido"; detail: string; at: string };

/**
 * Lê o estado na plataforma e compara situação e verba (o texto do anúncio remoto não é comparado).
 * `expected.status` nulo: só a verba, porque ativar no gerenciador é o caminho normal depois de criar.
 */
export async function postCheck(adapter: AdAdapter, target: { connectionId: string; externalId: string },
  expected: { status: "paused" | "active" | null; dailyBudgetCents: number }, now = new Date()): Promise<PostCheck> {
  const at = now.toISOString();
  try {
    const remote = await adapter.read(target, { action: "pause", newDailyBudgetCents: null });
    const problems = [
      ...expected.status && remote.status !== expected.status ? [`situação na plataforma: ${remote.status === "active" ? "ativa" : "pausada"}`] : [],
      ...remote.budgetCents !== null && remote.budgetCents !== expected.dailyBudgetCents
        ? [`verba diária na plataforma: ${remote.budgetCents} centavos, pedida: ${expected.dailyBudgetCents}`] : [],
    ];
    if (problems.length) return { status: "divergente", detail: problems.join("; "), at };
    return remote.budgetCents === null
      ? { status: "nao_conferido", detail: "A plataforma não informa a verba em vigor.", at }
      : { status: "conferido", detail: "Situação e verba conferem.", at };
  } catch (e) {
    return { status: "nao_conferido", detail: (e instanceof Error ? e.message : String(e)).slice(0, 200), at };
  }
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
