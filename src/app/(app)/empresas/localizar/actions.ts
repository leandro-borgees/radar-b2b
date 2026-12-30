"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { audit } from "@/modules/crm/server";
import { isValidCnpj, parseCnpjList } from "@/modules/prospecting/cnpj";
import { cityCode, fold, lookupMany, MAX_LOOKUP, search, SOURCE, ZONE_PAGE_SIZE, type Company } from "@/modules/prospecting/receita";
import { registerCompanies, type Registered } from "@/modules/prospecting/register";
import { byZone, ZONES, type Zone } from "@/modules/prospecting/zones";

export type Query = { uf: string; cnae: string; city: string; secondary: boolean; zone: string };
export type Results = {
  error?: string; companies?: Company[]; notes?: string[];
  query?: Query; job?: string; cursor?: string | null;
};

export async function lookupList(_: Results, form: FormData): Promise<Results> {
  await requireContext(COMMERCIAL);
  const { valid, invalid } = parseCnpjList(String(form.get("cnpjs") ?? "").slice(0, 5000));
  if (!valid.length) return { error: "Nenhum CNPJ válido na lista." };
  if (valid.length > MAX_LOOKUP) return { error: `Envie até ${MAX_LOOKUP} CNPJs por vez (foram ${valid.length}).` };
  const found = await lookupMany(valid);
  return {
    companies: found.flatMap((r) => (r.ok ? [r.company] : [])),
    notes: [
      ...invalid.slice(0, 20).map((v) => `${v.slice(0, 30)}: CNPJ inválido.`),
      ...found.flatMap((r) => (r.ok ? [] : [`${r.cnpj}: ${r.reason}`])),
    ],
  };
}

const querySchema = z.object({
  uf: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Informe a UF com duas letras."),
  cnae: z.string().transform((v) => v.replace(/\D/g, "")).refine((v) => v.length === 7, "O ramo da empresa tem 7 dígitos, como 8230-0/01."),
  city: z.string().trim().max(80),
  secondary: z.boolean(),
  zone: z.enum(["", ...(Object.keys(ZONES) as Zone[])]),
});
const token = z.string().min(1).max(500).nullable();

export async function searchProfile(_: Results, form: FormData): Promise<Results> {
  await requireContext(COMMERCIAL);
  const parsed = querySchema.safeParse({
    uf: form.get("uf"), cnae: form.get("cnae"), city: form.get("city") ?? "", secondary: form.get("secondary") === "on",
    zone: form.get("zone") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const query = parsed.data;
  // Zona só existe na capital: fora dela o filtro é ignorado.
  const zone = query.uf === "SP" && fold(query.city) === "sao paulo" ? query.zone : "";
  try {
    const job = token.parse(form.get("job"));
    const code = !job && query.city ? await cityCode(query.uf, query.city) : null;
    const page = await search({ ...query, cityCode: code, cursor: token.parse(form.get("cursor")), limit: zone ? ZONE_PAGE_SIZE : undefined }, {}, job);
    // Token e cursor são da fonte: ao retomar, o cursor já está embutido no token.
    if (page.job !== undefined) return { query, job: page.job };
    const companies = byZone(page.companies.filter((c) => !zone || c.zone === zone));
    const notes = [];
    if (query.zone && !zone) notes.push("O filtro de zona só vale para a cidade de São Paulo (UF SP) e foi ignorado.");
    if (page.inactive) notes.push(`${page.inactive} empresa(s) não ativa(s) omitida(s) neste trecho da busca.`);
    if (!companies.length) notes.push(page.cursor ? "Nenhuma ativa neste trecho: veja a próxima página." : "Nenhuma empresa ativa encontrada.");
    return { query, companies, cursor: page.cursor, notes };
  } catch (e) {
    return { query, error: e instanceof z.ZodError ? "Resposta inesperada da fonte." : e instanceof Error ? e.message : "Falha na busca." };
  }
}

export type Saved = { error?: string; results?: Registered[] };

export async function registerSelected(_: Saved, form: FormData): Promise<Saved> {
  const ctx = await requireContext(COMMERCIAL);
  const picked = [...new Set(form.getAll("cnpj").map(String))].filter(isValidCnpj);
  if (!picked.length) return { error: "Marque ao menos uma empresa." };
  if (picked.length > MAX_LOOKUP) return { error: `Marque até ${MAX_LOOKUP} empresas por vez.` };
  // O navegador manda só os CNPJs: os dados são consultados de novo no servidor.
  const found = await lookupMany(picked, {}, 30_000);
  const companies = found.flatMap((r) => (r.ok ? [r.company] : []));
  if (!companies.length) return { error: "Não foi possível consultar as empresas marcadas. Tente novamente." };
  const results = await registerCompanies(ctx.supabase, ctx.workspace.id, companies);
  const origin = form.get("origin") === "busca" ? "busca por perfil" : "lista de CNPJs";
  const queriedAt = new Date().toISOString();
  for (const r of results.filter((x) => x.outcome === "created" || x.outcome === "completed")) {
    const c = companies.find((x) => x.cnpj === r.cnpj)!;
    await audit(ctx, r.outcome === "created" ? "company.prospected" : "company.enriched", "companies", r.id!, {
      source: SOURCE, origin, queried_at: queriedAt, cnpj: c.cnpj, cnae: c.cnae, size: c.size, status: c.status,
    });
  }
  const missed = found.length - companies.length;
  return { results, error: missed ? `${missed} empresa(s) não puderam ser consultadas: marque e envie de novo.` : undefined };
}
