/**
 * Preparação de proposta pela Skill vigente, no runtime de agentes: a saída é uma sugestão de texto com
 * pendências, para uma pessoa copiar se quiser. Nada é gravado na proposta nem enviado ao cliente.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { date } from "@/lib/format";
import { stable } from "@/modules/agents/approvals";
import { activeSkill } from "@/modules/skills/active";
import { requestRun } from "@/modules/skills/service";
import { publicItems } from "./pricing";

export const PROPOSAL_SKILL = "proposta-e-revisao";

type VersionData = { items: unknown; delivery_estimate: string | Date | null; valid_until: string | Date | null };
const day = (v: string | Date) => date((v instanceof Date ? v.toISOString() : v).slice(0, 10));

/** Só o que o cliente já vê; sem nome de ninguém e sem valores. */
export function proposalInput(v: VersionData) {
  const escopo = publicItems(v.items).map((i) => `${i.quantity} x ${i.description}${[i.variant, i.engraving].filter(Boolean).map((x) => `, ${x}`).join("")}`).join("; ");
  const condicoes = [v.delivery_estimate && `Entrega prevista: ${day(v.delivery_estimate)}`,
    v.valid_until && `Validade: ${day(v.valid_until)}`, "Valores conforme cotação do sistema"].filter(Boolean).join(". ");
  return { escopo: escopo.slice(0, 4000), condicoes };
}

/** O rascunho muda sem trocar de id: o conteúdo entra na chave para a sugestão velha não passar por atual. */
export const proposalSkillKey = (quoteVersionId: string, skillVersionId: string, v: VersionData) =>
  `proposal-skill:${quoteVersionId}:${skillVersionId}:${sha256(stable(proposalInput(v))).slice(0, 16)}`;

/** `db` é o cliente de servidor: quem chama já conferiu o papel e a operação. */
export async function requestProposalText(db: SupabaseClient, ws: string, quoteVersionId: string, userId: string) {
  const skill = await activeSkill(db, ws, PROPOSAL_SKILL);
  if (!skill) throw new Error("A Skill de proposta não está ativa.");
  const { data, error } = await db.from("quote_versions").select("items,delivery_estimate,valid_until")
    .eq("workspace_id", ws).eq("id", quoteVersionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Versão da cotação não encontrada.");
  return requestRun(db, ws, skill.versionId, proposalInput(data as VersionData),
    { userId, dryRun: false, dedupeKey: proposalSkillKey(quoteVersionId, skill.versionId, data as VersionData) });
}
