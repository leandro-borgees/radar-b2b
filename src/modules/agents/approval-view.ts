/**
 * O pedido de aprovação em português, por tipo de ação. Os valores aprovados vêm de `content`
 * (o que entra no hash); o que é buscado no banco serve só de rótulo. O que não existe fica "não informado".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { brl, date } from "@/lib/format";
import { stable } from "@/modules/agents/approvals";
import { CATEGORIES, type Category } from "@/modules/privacy/retention";
import { estimatedUsd } from "@/modules/studio/video";

export const NONE = "não informado";

export type ApprovalData = { action_kind: string; subject: string; content: Record<string, unknown>; amount_cents: number | null };
type SkillContent = Record<string, unknown>;
type ProcessContent = { name?: string; risk?: string; steps?: { key: string; title: string; dependsOn?: string[] }[] };
export type Lookups = {
  campaigns: Map<string, { name: string; channel: string }>;
  accounts: Map<string, string>;
  briefs: Map<string, string>;
  skills: Map<string, { number: number; contentHash: string; content: SkillContent; published: { number: number; content: SkillContent } | null }>;
  processes: Map<string, { contentHash: string; content: ProcessContent }>;
};
export type ApprovalView = {
  kind: string; what: string; target: string; content: [string, string][];
  /** [campo, antes, depois] */
  changes: [string, string, string][];
  cost: string; reason: string; risk: string; warning: string | null;
  /** Onde o pedido é refeito depois de uma correção; null = não há caminho. */
  redo: { href: string; label: string } | null;
};

const text = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return NONE;
  if (Array.isArray(v)) return v.length ? v.map(text).join("\n") : NONE;
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}: ${text(x)}`).join("; ") || NONE;
  return typeof v === "boolean" ? (v ? "sim" : "não") : String(v);
};
const money = (v: unknown) => (typeof v === "number" ? brl(v) : NONE);
const CHANNEL: Record<string, string> = { google_search: "Google (pesquisa)", instagram: "Instagram" };
const LEVEL: Record<string, string> = { low: "baixo", medium: "médio", high: "alto" };

const SKILL_LABEL: Record<string, string> = {
  name: "Nome", purpose: "Finalidade", domain: "Área", agent: "Agente", instructions: "Instruções", knowledge: "Conhecimento",
  rules: "Regras", steps: "Passos", validations: "Validações", exceptions: "Exceções", stopConditions: "Condições de parada",
  escalation: "Quando chamar uma pessoa", slaMinutes: "Prazo (minutos)", maxTokens: "Teto de tokens", autonomy: "Autonomia",
  evidenceRequired: "Exige evidência", inputs: "Entradas", outputs: "Saídas", tools: "Ferramentas", dependencies: "Dependências",
  examples: "Exemplos",
};
const AUTONOMY: Record<string, string> = { off: "Desligado", suggest: "Sugestão", approval: "Com aprovação", auto_limited: "Automático limitado" };

export function describeApproval(a: ApprovalData, l: Lookups): ApprovalView {
  const c = a.content ?? {};
  const id = (k: string) => String(c[k] ?? "");
  const base: ApprovalView = {
    kind: a.action_kind, what: NONE, target: NONE, content: [], changes: [],
    cost: money(a.amount_cents), reason: NONE, risk: NONE, warning: null, redo: null,
  };

  if (a.action_kind === "ads.change") {
    const campaign = l.campaigns.get(id("campaignId"));
    const action = id("action");
    const current = money(c.currentDailyBudgetCents);
    return {
      ...base, kind: "Mudança em campanha de anúncio",
      what: ({ set_budget: "Alterar a verba diária da campanha", pause: "Pausar a campanha", resume: "Reativar a campanha" } as Record<string, string>)[action] ?? NONE,
      target: `Campanha ${campaign?.name ?? NONE}${campaign ? ` (${CHANNEL[campaign.channel] ?? campaign.channel})` : ""}; ID na plataforma: ${text(c.externalId)}; conta: ${l.accounts.get(id("connectionId")) ?? NONE}`,
      content: action === "set_budget" ? [] : [["Verba diária da campanha", current]],
      changes: action === "set_budget" ? [["Verba diária", current, money(c.newDailyBudgetCents)]]
        : action === "pause" ? [["Situação", NONE, "Pausada"]] : action === "resume" ? [["Situação", NONE, "Ativa"]] : [],
      cost: action === "set_budget" ? `nova verba de ${money(c.newDailyBudgetCents)} por dia` : action === "resume" ? `até ${current} por dia` : "sem custo novo",
      risk: action === "pause" ? "Reduz gasto; os anúncios deixam de veicular."
        : action === "resume" ? "A campanha volta a gastar dinheiro real." : "Muda quanto dinheiro real é gasto por dia.",
      redo: { href: "/anuncios/autorizacoes", label: "Refazer em Autorizações de mídia" },
    };
  }

  if (a.action_kind === "media.generate") {
    const video = typeof c.duration === "number";
    return {
      ...base, kind: "Geração paga de mídia",
      what: video ? "Gerar um vídeo em serviço pago" : "Gerar uma imagem em serviço pago",
      target: `Briefing ${l.briefs.get(id("briefId")) ?? NONE}`,
      content: [
        ["Pedido enviado ao gerador", text(c.prompt)], ["Formato", text(c.format)],
        video ? ["Duração", `${c.duration} segundos`] : ["Tamanho", text(c.size)], ["Modelo", text(c.model)],
        ...(video ? [["Foto de referência", text(c.referenceUrl)] as [string, string]] : []),
      ],
      cost: a.amount_cents !== null ? brl(a.amount_cents)
        : video ? `US$ ${estimatedUsd(c.duration as number).toFixed(2)} (estimativa pelo preço de lista)` : NONE,
      risk: "Cobrança no provedor, mesmo que o resultado não seja aproveitado.",
      redo: { href: "/estudio", label: "Refazer no Estúdio" },
    };
  }

  if (a.action_kind === "skill.publish") {
    const v = l.skills.get(id("versionId"));
    const now = v?.content ?? {};
    const before = v?.published;
    // Todo campo que exista em qualquer uma das duas versões: nada muda sem aparecer.
    const keys = [...new Set([...Object.keys(SKILL_LABEL), ...Object.keys(now), ...Object.keys(before?.content ?? {})])]
      .filter((k) => k in now || (before && k in before.content));
    const show = (k: string, x: unknown) => (k === "autonomy" ? AUTONOMY[String(x)] ?? text(x) : text(x));
    const fields = keys.map((k): [string, string, string] =>
      [SKILL_LABEL[k] ?? k, before ? show(k, before.content[k]) : NONE, show(k, now[k])]);
    const changed = fields.filter((_, i) => stable(before?.content[keys[i]]) !== stable(now[keys[i]]));
    return {
      ...base, kind: "Publicação de Skill",
      what: v ? `Publicar a versão ${v.number} da Skill` : "Publicar uma versão de Skill",
      target: `Skill ${text(now.name)}${before ? `; versão publicada hoje: ${before.number}` : "; nenhuma versão publicada hoje"}`,
      content: !before ? fields.map(([label, , value]) => [label, value])
        : changed.length ? [] : [["Diferenças", "Nenhuma diferença em relação à versão publicada."]],
      changes: before ? changed : [],
      cost: a.amount_cents === null ? NONE : brl(a.amount_cents),
      risk: "A versão publicada passa a orientar o agente nas próximas execuções.",
      warning: !v ? "A versão pedida não foi encontrada: não aprove sem conferir em Skills."
        : v.contentHash !== id("contentHash") ? "O conteúdo da versão mudou desde o pedido: peça a aprovação de novo." : null,
      redo: { href: "/skills", label: "Corrigir em Skills" },
    };
  }

  if (a.action_kind === "process.step") {
    const v = l.processes.get(id("versionId"));
    const steps = v?.content.steps ?? [];
    const step = steps.find((s) => s.key === id("step"));
    const next = steps.filter((s) => s.dependsOn?.includes(id("step"))).map((s) => s.title);
    const before = (Array.isArray(c.before) ? c.before : []) as { summary?: string | null; output?: unknown }[];
    return {
      ...base, kind: "Etapa de processo",
      what: c.dryRun === true ? "Liberar a continuação de um teste (sem efeito externo)" : "Liberar a continuação do processo",
      target: `Processo ${v?.content.name ?? NONE}; etapa ${step?.title ?? NONE}`,
      content: [
        ["Etapas liberadas em seguida", text(next)],
        ["Resultado das etapas anteriores (evidência)", before.length ? before.map((b) => b.summary || text(b.output)).join("\n") : NONE],
      ],
      cost: a.amount_cents === null ? NONE : brl(a.amount_cents),
      risk: v?.content.risk ? `Risco cadastrado no processo: ${LEVEL[v.content.risk] ?? v.content.risk}.` : NONE,
      warning: !v ? "A versão do processo não foi encontrada: não aprove sem conferir."
        : v.contentHash !== id("contentHash") ? "O conteúdo da versão mudou desde o pedido."
          : c.publishedVersionId !== c.versionId ? "O processo tem outra versão publicada (ou nenhuma) desde o início desta execução." : null,
      redo: { href: "/processos", label: "Corrigir em Processos" },
    };
  }

  if (a.action_kind === "privacy.purge") {
    const ids = (c.ids ?? {}) as Record<string, unknown[]>;
    const cutoffs = (c.cutoffs ?? {}) as Record<string, string>;
    return {
      ...base, kind: "Expurgo de dados (LGPD)", what: "Apagar ou limpar dados antigos",
      target: "Dados desta operação, conforme a prévia",
      content: Object.entries(ids).map(([k, list]) => [CATEGORIES[k as Category] ?? k,
        `${list.length} registro(s)${cutoffs[k] ? `, anteriores a ${date(cutoffs[k])}` : ""}`]),
      cost: "sem custo", reason: "Prazo de retenção configurado.", risk: "Não pode ser desfeito.",
      redo: { href: "/configuracoes/privacidade", label: "Gerar nova prévia em Privacidade" },
    };
  }

  return { ...base, content: Object.entries(c).map(([k, v]) => [k, text(v)]) };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Nomes e versões para os pedidos da página. Falha de leitura vira "não informado", não derruba a tela. */
export async function loadLookups(db: SupabaseClient, ws: string, approvals: ApprovalData[]): Promise<Lookups> {
  const ids = (kind: string, key: string) => [...new Set(approvals.filter((a) => a.action_kind === kind)
    .map((a) => String(a.content?.[key] ?? "")).filter((v) => UUID.test(v)))];
  async function rows<T>(table: string, cols: string, column: string, values: string[]): Promise<T[]> {
    if (!values.length) return [];
    const { data, error } = await db.from(table).select(cols).eq("workspace_id", ws).in(column, values);
    if (error) console.error(error.message);
    return (data ?? []) as T[];
  }
  type Version = { id: string; skill_id: string; number: number; content: SkillContent; content_hash: string };
  const [campaigns, accounts, briefs, skills, processes] = await Promise.all([
    rows<{ id: string; name: string; channel: string }>("campaigns", "id,name,channel", "id", ids("ads.change", "campaignId")),
    rows<{ id: string; display_name: string }>("connections", "id,display_name", "id", ids("ads.change", "connectionId")),
    rows<{ id: string; name: string }>("creative_briefs", "id,name", "id", ids("media.generate", "briefId")),
    rows<Version>("skill_versions", "id,skill_id,number,content,content_hash", "id", ids("skill.publish", "versionId")),
    rows<{ id: string; content: ProcessContent; content_hash: string }>("process_versions", "id,content,content_hash", "id", ids("process.step", "versionId")),
  ]);
  const skillIds = [...new Set(skills.map((v) => v.skill_id))];
  const published = skillIds.length ? (await db.from("skill_versions").select("skill_id,number,content")
    .eq("workspace_id", ws).eq("status", "published").in("skill_id", skillIds)).data ?? [] : [];
  return {
    campaigns: new Map(campaigns.map((c) => [c.id, c])),
    accounts: new Map(accounts.map((c) => [c.id, c.display_name])),
    briefs: new Map(briefs.map((b) => [b.id, b.name])),
    skills: new Map(skills.map((v) => [v.id, {
      number: v.number, contentHash: v.content_hash, content: v.content,
      published: (published as { skill_id: string; number: number; content: SkillContent }[]).find((p) => p.skill_id === v.skill_id) ?? null,
    }])),
    processes: new Map(processes.map((v) => [v.id, { contentHash: v.content_hash, content: v.content }])),
  };
}
