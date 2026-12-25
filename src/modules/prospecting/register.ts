/** Cadastro das empresas escolhidas. workspaceId sempre resolvido no servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isProtected, upsertCompany } from "@/modules/crm/service";
import { canRegister } from "./cnpj";
import type { Company } from "./receita";

export type Outcome = "created" | "completed" | "existing" | "protected" | "duplicate" | "unsupported" | "error";
export type Registered = { cnpj: string; name: string; outcome: Outcome; id?: string };

/** A gravação usa db, o cliente do usuário. */
export async function registerCompanies(db: SupabaseClient, workspaceId: string,
  companies: Company[]): Promise<Registered[]> {
  const out: Registered[] = [];
  for (const c of companies) {
    const add = (outcome: Outcome, id?: string) => out.push({ cnpj: c.cnpj, name: c.name, outcome, id });
    try {
      if (!canRegister(c.cnpj)) { add("unsupported"); continue; }
      const found = await db.from("companies").select("id,city,state").eq("workspace_id", workspaceId).eq("document", c.cnpj).maybeSingle();
      if (found.error) throw new Error(found.error.message);
      if (found.data) {
        const id = found.data.id as string;
        if (await isProtected(db, workspaceId, id)) { add("protected"); continue; }
        // Completa só o que está vazio; o que alguém preencheu nunca é sobrescrito.
        const patch = Object.fromEntries(Object.entries({ city: c.city, state: c.state })
          .filter(([k, v]) => v && !found.data![k as "city" | "state"]));
        if (!Object.keys(patch).length) { add("existing", id); continue; }
        const saved = await db.from("companies").update(patch).eq("workspace_id", workspaceId).eq("id", id).select("id");
        if (saved.error || !saved.data?.length) throw new Error(saved.error?.message ?? "sem permissão para completar");
        add("completed", id);
        continue;
      }
      // Mesmo nome sem CNPJ: não funde nem duplica; alguém precisa conferir.
      const same = await db.from("companies").select("id").eq("workspace_id", workspaceId)
        .ilike("name", c.name.replace(/[\\%_]/g, "\\$&")).is("document", null).limit(1);
      if (same.error) throw new Error(same.error.message);
      if (same.data?.length) { add("duplicate", same.data[0].id as string); continue; }
      const r = await upsertCompany(db, workspaceId,
        { name: c.name, document: c.cnpj, city: c.city ?? undefined, state: c.state ?? undefined });
      // Nome fantasia vira apelido, para a busca reconhecer a empresa.
      if (r.created && c.tradeName) {
        const alias = await db.from("companies").update({ aliases: [c.tradeName] }).eq("workspace_id", workspaceId).eq("id", r.id);
        if (alias.error) console.error("apelido da empresa", alias.error.message);
      }
      add(r.created ? "created" : "existing", r.id);
    } catch (e) {
      console.error("cadastro por CNPJ", e instanceof Error ? e.message : e);
      add("error");
    }
  }
  return out;
}
