/**
 * Entradas que o próprio Radar preenche numa etapa de Skill, no instante de executar. Lista fechada:
 * só contagens registradas, sem valor em dinheiro nem nome de pessoa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { openPipeline } from "@/modules/reports/goal";
import { localDay } from "@/modules/reports/metrics";
import { loadExclusions } from "@/modules/reports/sales";

export const COMPUTED = {
  indicadores: "Contagens de hoje (leads, propostas, ações vencidas)",
  funil: "Oportunidades por etapa do funil (lista)",
  periodo: "Data da leitura",
} as const;
type Computed = keyof typeof COMPUTED;

const NAME = /^\{\{(\w+)\}\}$/;
const nameOf = (value: string): Computed | null => {
  const name = NAME.exec(value.trim())?.[1];
  if (!name) return null;
  if (!Object.hasOwn(COMPUTED, name)) throw new Error(`Entrada automática desconhecida: {{${name}}}. Use ${Object.keys(COMPUTED).map((k) => `{{${k}}}`).join(", ")}.`);
  return name as Computed;
};

/** Valor de exemplo, do mesmo tipo do real, para conferir o contrato da Skill antes de publicar. */
export const sampleInputs = (input: Record<string, string>) => Object.fromEntries(Object.entries(input).map(([k, v]) => {
  const name = nameOf(v);
  return [k, name === null ? v : name === "funil" ? ["amostra"] : "amostra"];
}));

const must = <T>(r: { data: T; error: { message: string } | null; count?: number | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r;
};

export async function resolveInputs(db: SupabaseClient, ws: string, input: Record<string, string>, now = new Date()) {
  const zone = (must(await db.from("workspaces").select("timezone").eq("id", ws).single()).data as { timezone: string }).timezone;
  const count = (table: string) => db.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", ws);
  const stages = async () => {
    const list = must(await db.from("funnel_stages").select("id,name,kind").eq("workspace_id", ws).order("position")).data as
      { id: string; name: string; kind: string }[];
    return Promise.all(list.map(async (s) => ({ ...s,
      n: must(await db.from("opportunities").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("stage_id", s.id)).count ?? 0 })));
  };
  const build: Record<Computed, () => Promise<string | string[]>> = {
    periodo: async () => `posição em ${new Intl.DateTimeFormat("pt-BR", { timeZone: zone }).format(now)}`,
    funil: async () => {
      const list = (await stages()).map((s) => `${s.name}: ${s.n}`);
      if (!list.length) throw new Error("Funil sem etapas configuradas: não há o que analisar.");
      return list;
    },
    indicadores: async () => {
      const open = (await stages()).filter((s) => s.kind === "open").reduce((t, s) => t + s.n, 0);
      const late = must(await count("opportunities").lt("next_action_at", now.toISOString()).is("won_at", null).is("loss_reason", null)).count ?? 0;
      // A mesma conta de propostas abertas do painel da meta.
      const { count: proposals } = await openPipeline(db, ws, localDay(now.toISOString(), zone), new Set((await loadExclusions(db, ws)).ids.keys()));
      return `${open} oportunidades em andamento; ${late} com próxima ação vencida; ${proposals} propostas abertas`;
    },
  };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    const name = nameOf(value);
    out[key] = name ? await build[name]() : value;
  }
  return out;
}
