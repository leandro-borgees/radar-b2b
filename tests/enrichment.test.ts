/** Enriquecimento contra o banco das migrações (PGlite), com site e DNS simulados. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { createTask, executeTask, type Deps as RuntimeDeps } from "@/modules/agents/runtime";
import { loadProfile } from "@/modules/companies/profile";
import { enrichment } from "@/modules/contacts/agent";
import { qualityMetrics } from "@/modules/contacts/classify";
import { findContact, loadContacts } from "@/modules/contacts/find";
import { allContacts, queueContactSearch } from "@/modules/contacts/jobs";
import { addDecisionMaker, editContact, reviewContact, suppressContact } from "@/modules/contacts/review";
import { isSuppressed, suppress } from "@/modules/contacts/suppression";
import { registerCompanies } from "@/modules/prospecting/register";
import { toCompany } from "@/modules/prospecting/receita";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string;
beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ws = (await seedWorkspace(pg, "enriq")).ws;
}, 60_000);

const dns = { mx: async () => [{ exchange: "mx.example" }], address: async () => ["192.0.2.1"] };
const site = (domain: string, body: string) => async (url: string) => {
  if (url !== `https://${domain}/`) throw new Error("404");
  return { url, text: body };
};
const company = async (name: string, domain: string | null) =>
  (await db.from("companies").insert({ workspace_id: ws, name, domain }).select("id").single()).data!.id as string;
const contact = async (companyId: string, v: Record<string, unknown>) =>
  (await db.from("contacts").insert({ workspace_id: ws, company_id: companyId, name: "Contato geral", source: "Site: antigo", ...v })
    .select("id").single()).data!.id as string;

describe("supressão", () => {
  it("vale por canal e por any, com variantes de telefone e descadastro antigo", async () => {
    await suppress(db, ws, "email", " Sair@A.com ", "pediu");
    await suppress(db, ws, "email", "sair@a.com", "repetido");
    expect(await isSuppressed(db, ws, "email", "SAIR@a.com")).toBe(true);
    expect(await isSuppressed(db, ws, "email", "outro@a.com")).toBe(false);
    await suppress(db, ws, "any", "(11) 98888-7777", "pediu");
    expect(await isSuppressed(db, ws, "phone", "551188887777")).toBe(true);
    expect(await isSuppressed(db, ws, "whatsapp", "5511988887777")).toBe(true);
    const id = await company("Descadastrada", null);
    await contact(id, { phone: "5511977776666", whatsapp_permission: "opted_out" });
    expect(await isSuppressed(db, ws, "whatsapp", "11977776666")).toBe(true);
    expect(await isSuppressed(db, ws, "phone", "11977776666")).toBe(false);
    expect(await isSuppressed(db, ws, "phone", "abc")).toBe(true);
  });
  it("erro de banco lança em vez de liberar", async () => {
    await expect(isSuppressed(db, "nao-e-uuid", "email", "a@b.com")).rejects.toThrow();
  });
});

describe("reenriquecimento", () => {
  it("busca de novo quando só há contato inválido, com evidência por campo e sem repetir o reprovado", async () => {
    const id = await company("Alfa", "alfa.com.br");
    const bad = await contact(id, { email: "velho@alfa.com.br" });
    expect(await reviewContact(db, ws, bad, "invalid")).toBe(true);
    const get = site("alfa.com.br", "velho@alfa.com.br compras@alfa.com.br (11) 3111-2222");
    expect(await findContact(db, ws, id, { get, dns })).toMatchObject({ searched: true, created: 2, status: "complete" });
    const rows = await loadContacts(db, ws, id);
    expect(rows.find((r) => r.email === "velho@alfa.com.br")).toMatchObject({ status: "invalid", validation_level: "human" });
    expect(rows.find((r) => r.email === "compras@alfa.com.br")).toMatchObject({
      status: "probable", validation_level: "technical", kind: "department_email", department: "compras", whatsapp_permission: "unknown" });
    const ev = await db.from("contact_evidence").select("source_url,method,confidence,field").eq("workspace_id", ws)
      .eq("contact_id", rows.find((r) => r.email === "compras@alfa.com.br")!.id);
    expect((ev.data as Record<string, unknown>[])[0]).toMatchObject({ source_url: "https://alfa.com.br/", field: "email", confidence: 70 });
    // Já há e-mail e telefone aproveitáveis: nova passada não consulta o site.
    expect((await findContact(db, ws, id, { get, dns })).searched).toBe(false);
  });
  it("telefone de outra empresa vira conflito para revisão", async () => {
    const id = await company("Beta", "beta.com.br");
    const r = await findContact(db, ws, id, { get: site("beta.com.br", "(11) 3111-2222"), dns });
    expect(r).toMatchObject({ created: 0, status: "review" });
    expect(r.conflicts).toHaveLength(1);
  });
  it("validação inconclusiva mantém o estado; edição zera a validação", async () => {
    const id = await company("Gama", "gama.com.br");
    const c = await contact(id, { email: "contato@gama.com.br", status: "probable", validation_level: "technical" });
    const down = { mx: async () => { throw Object.assign(new Error("t"), { code: "ETIMEOUT" }); }, address: dns.address };
    await findContact(db, ws, id, { dns: down });
    expect((await loadContacts(db, ws, id))[0].status).toBe("probable");
    await editContact(db, ws, c, { name: "Contato geral", job_title: null, email: "mkt@gama.com.br", phone: null, source: "ligação" });
    expect((await loadContacts(db, ws, id))[0]).toMatchObject({ status: "discovered", validation_level: null, department: "marketing" });
  });
  it("suprimir o único canal torna não elegível, e a coleta não reativa", async () => {
    const id = await company("Delta", "delta.com.br");
    const c = await contact(id, { email: "contato@delta.com.br" });
    expect(await suppressContact(db, ws, c, "email", "pediu para sair")).toBe(true);
    await findContact(db, ws, id, { get: site("delta.com.br", "contato@delta.com.br"), dns });
    const rows = await loadContacts(db, ws, id);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("ineligible");
  });
  it("decisor exige fonte e grava a evidência do nome", async () => {
    const id = await company("Epsilon", null);
    const v = { name: "Ana Souza", jobTitle: "Compradora", sourceUrl: "", department: "compras" as const, email: null, phone: null };
    expect(await addDecisionMaker(db, ws, id, v)).toHaveProperty("problem");
    expect(await addDecisionMaker(db, ws, id, { ...v, sourceUrl: "https://epsilon.com.br/equipe" })).toHaveProperty("id");
  });
});

describe("legado, permissão e canais", () => {
  const dead = { mx: async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); }, address: dns.address };

  it("o lote alcança o legado nunca verificado e a empresa que só tem telefone", async () => {
    const w = (await seedWorkspace(pg, "legado")).ws;
    const make = async (name: string, v: Record<string, unknown>) => {
      const id = (await db.from("companies").insert({ workspace_id: w, name }).select("id").single()).data!.id as string;
      await db.from("contacts").insert({ workspace_id: w, company_id: id, name: "Contato geral", source: "Site: x", ...v });
      return id;
    };
    const legacy = await make("Legado", { email: "a@morto.com.br", phone: "551130001111" });
    const phoneOnly = await make("Fone", { phone: "551130002222", validation_level: "technical", status: "probable" });
    await make("Completa", { email: "a@ok.com.br", phone: "551130003333", validation_level: "technical", status: "probable" });
    expect(await queueContactSearch(db, w)).toBe(2);
    const jobs = (await db.from("jobs").select("payload").eq("workspace_id", w)).data as { payload: { companyId: string } }[];
    expect(jobs.map((j) => j.payload.companyId).sort()).toEqual([legacy, phoneOnly].sort());
  });
  it("sem nada a buscar, registra a passada", async () => {
    const id = await company("Theta", "theta.com.br");
    await contact(id, { email: "a@theta.com.br", phone: "551130004444" });
    expect((await findContact(db, ws, id, { dns })).searched).toBe(false);
    expect((await db.from("companies").select("enriched_at").eq("id", id).single()).data!.enriched_at).toBeTruthy();
    expect((await findContact(db, ws, id, { dns: dead, get: site("theta.com.br", "") })).searched).toBe(false);
  });
  it("permissão não acompanha número novo; descadastro fica preso ao antigo", async () => {
    const id = await company("Iota", null);
    const base = { name: "Contato geral", job_title: null, email: null, source: "ligação" };
    const ok = await contact(id, { phone: "5511955550001", whatsapp_permission: "marketing", permission_source: "feira", permission_at: new Date().toISOString() });
    await editContact(db, ws, ok, { ...base, phone: "5511955550002" });
    const out = await contact(id, { phone: "5511955550003", whatsapp_permission: "opted_out" });
    await editContact(db, ws, out, { ...base, phone: "5511955550004" });
    const rows = await loadContacts(db, ws, id);
    expect(rows.find((r) => r.id === ok)).toMatchObject({ whatsapp_permission: "unknown", permission_source: null });
    expect(rows.find((r) => r.id === out)?.whatsapp_permission).toBe("opted_out");
    expect(await isSuppressed(db, ws, "whatsapp", "5511955550003")).toBe(true);
  });
  it("suprimir WhatsApp bloqueia o envio; um canal suprimido não derruba o registro", async () => {
    const id = await company("Kappa", "kappa.com.br");
    const c = await contact(id, { email: "a@kappa.com.br", phone: "5511955550005" });
    await suppressContact(db, ws, c, "whatsapp", "pediu para sair");
    await suppressContact(db, ws, c, "email", "pediu para sair");
    await findContact(db, ws, id, { force: true, dns, get: site("kappa.com.br", "a@kappa.com.br") });
    expect((await loadContacts(db, ws, id))[0]).toMatchObject({ whatsapp_permission: "opted_out", status: "probable" });
  });
  it("ocasião passada não orienta a abordagem", async () => {
    const id = await company("Lambda", null);
    await db.from("signals").insert({ workspace_id: ws, kind: "exhibiting", company_id: id, company_name: "Lambda",
      description: "Feira antiga", source_name: "teste", dedupe_key: "l", occurs_on: "2020-01-01" });
    const p = (await loadProfile(db, ws, id))!;
    expect(p.dossier.signals).toEqual([]);
    expect(p.dossier.departmentsFromSignals).toBe(false);
  });
});

describe("lote, cadastro, perfil e métricas", () => {
  it("lote é limitado, avança e só existe por pedido", async () => {
    const other = (await seedWorkspace(pg, "lote")).ws;
    for (let i = 0; i < 25; i++) await db.from("companies").insert({ workspace_id: other, name: `Empresa ${i}` });
    expect(await queueContactSearch(db, other, 500)).toBe(20);
    expect(await queueContactSearch(db, other)).toBe(5);
    expect(await queueContactSearch(db, other)).toBe(0);
    const { jobs } = await import("@/modules/contacts/jobs");
    expect(jobs.schedule).toBeUndefined();
  });
  it("completa a empresa pela base pública sem sobrescrever e monta o dossiê só com o que existe", async () => {
    const source = toCompany({ cnpj: "47960950000121", razao_social: "ZETA LTDA", nome_fantasia: "Zeta", cnae_fiscal: 8230001,
      cnae_fiscal_descricao: "Feiras", municipio: "SAO PAULO", uf: "SP", cep: "03000000", porte: "DEMAIS", descricao_situacao_cadastral: "ATIVA" })!;
    const [made] = await registerCompanies(db, ws, [source]);
    expect(made.outcome).toBe("created");
    await db.from("signals").insert({ workspace_id: ws, kind: "exhibiting", company_id: made.id, company_name: "Zeta",
      description: "Vai expor", source_name: "teste", dedupe_key: "z" });
    await db.from("products").insert([
      { workspace_id: ws, slug: "caneta", name: "Caneta metal", published: true },
      { workspace_id: ws, slug: "oculto", name: "Sacola oculta", published: false },
    ]);
    const p = (await loadProfile(db, ws, made.id!))!;
    expect(p.company).toMatchObject({ cnae: "8230001", zone: "leste", trade_name: "Zeta" });
    expect(p.dossier.products.map((x) => x.name)).toEqual(["Caneta metal"]);
    expect(p.dossier.departments).toEqual(["marketing", "eventos"]);
    expect(p.dossier.limitations).toContain("Nenhum contato aproveitável.");
  });
  it("precisão só conta revisão humana", async () => {
    const contacts = await allContacts(db, ws);
    const m = qualityMetrics([], contacts);
    expect(m.precision).toEqual({ n: 0, total: 1 });
    expect(m.completeness.email).toEqual({ n: 0, total: 0 });
  });
});

describe("agente de enriquecimento", () => {
  const runtime = (get: Parameters<typeof findContact>[3]): RuntimeDeps => ({
    handlers: [enrichment(get)],
    ai: () => { throw new Error("sem IA"); },
  });
  const run = async (companyId: string, createdBy: string | null, domain: string) => {
    if (!createdBy) await db.from("agent_configs").upsert(
      { workspace_id: ws, agent: "enrichment", enabled: true, autonomy: "suggest" }, { onConflict: "workspace_id,agent" });
    const { id } = await createTask(db, ws, { agent: "enrichment", kind: "enrichment.company", title: "Enriquecer", input: { companyId }, createdBy });
    return executeTask(db, id, runtime({ get: site(domain, `rh@${domain}`), dns }));
  };
  it("em modo sugestão não grava; a pedido do operador grava", async () => {
    const id = await company("Eta", "eta.com.br");
    expect(await run(id, null, "eta.com.br")).toBe("waiting_human");
    expect(await loadContacts(db, ws, id)).toHaveLength(0);
    const user = (await pg.query<{ user_id: string }>("select user_id from memberships where workspace_id=$1", [ws])).rows[0].user_id;
    expect(await run(id, user, "eta.com.br")).toBe("done");
    expect((await loadContacts(db, ws, id))[0]).toMatchObject({ department: "rh" });
  });
});
