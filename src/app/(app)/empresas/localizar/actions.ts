"use server";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { audit } from "@/modules/crm/server";
import { isValidCnpj, parseCnpjList } from "@/modules/prospecting/cnpj";
import { cityCode, lookupMany, MAX_LOOKUP, search, SOURCE, type Company } from "@/modules/prospecting/receita";
import { registerCompanies, type Registered } from "@/modules/prospecting/register";

export type Query = { uf: string; cnae: string; city: string; secondary: boolean };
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
  cnae: z.string().transform((v) => v.replace(/\D/g, "")).refine((v) => v.length === 7, "O CNAE tem 7 dígitos, como 8230-0/01."),
  city: z.string().trim().max(80),
  secondary: z.boolean(),
});
const token = z.string().min(1).max(500).nullable();

export async function searchProfile(_: Results, form: FormData): Promise<Results> {
  await requireContext(COMMERCIAL);
  const parsed = querySchema.safeParse({
    uf: form.get("uf"), cnae: form.get("cnae"), city: form.get("city") ?? "", secondary: form.get("secondary") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const query = parsed.data;
  try {
    const job = token.parse(form.get("job"));
    const code = !job && query.city ? await cityCode(query.uf, query.city) : null;
    const page = await search({ ...query, cityCode: code, cursor: token.parse(form.get("cursor")) }, {}, job);
    // Token e cursor são da fonte: ao retomar, o cursor já está embutido no token.
    if (page.job !== undefined) return { query, job: page.job };
    const notes = [];
    if (page.inactive) notes.push(`${page.inactive} empresa(s) não ativa(s) omitida(s) nesta página.`);
    if (!page.companies.length) notes.push(page.cursor ? "Nenhuma ativa nesta página: veja a próxima." : "Nenhuma empresa ativa encontrada.");
    return { query, companies: page.companies, cursor: page.cursor, notes };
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
  const results = await registerCompanies(ctx.supabase, adminClient(), ctx.workspace.id, companies);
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
