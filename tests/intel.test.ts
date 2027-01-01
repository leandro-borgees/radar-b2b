import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { denial } from "@/modules/agents/registry";
import type { AgentContext } from "@/modules/agents/types";
import { agents } from "@/modules/intel/agent";
import { BASE_EVENTS, CONFIRMED, prospectFrom } from "@/modules/intel/calendar";
import { copyYear, importBase } from "@/modules/intel/calendar-service";
import { runSignalSource } from "@/modules/intel/collect";
import { recommendations } from "@/modules/intel/competitors";
import { extractCandidates, feedItems } from "@/modules/intel/extract";
import { rowsToSignals } from "@/modules/intel/import";
import { schedule } from "@/modules/intel/jobs";
import { ambiguity, deadlines, findSimilar, hasSufficientEvidence, priority } from "@/modules/intel/rules";
import { BlockedError } from "@/modules/radar/net";
import { acceptBatch, acceptSignal, approveReview, dismissSignal, previewConfirmation, previewContacts, reclassifyAfterConfirmation, recentFeedback, recordFeedback, refreshSignals, saveSignals, storeSignals, type NewSignal } from "@/modules/signals/service";
import { dedupeKey } from "@/modules/signals/signal";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const signal = (over: Partial<NewSignal> = {}): NewSignal => ({
  kind: "inauguration", companyName: "Padaria Alfa", description: "Nova loja", occursOn: "2099-06-20", city: "São Paulo",
  sourceName: "Teste", sourceUrl: "https://exemplo.invalid/a", evidence: null, score: null, ...over,
});

describe("prazos e prioridade", () => {
  it("separa a janela de abordagem do limite de produção", () => {
    const d = deadlines("fair", "2027-06-21", {});
    // Padrões: 24 dias de cadeia; feira começa 90 dias antes e a janela fecha 60 antes.
    expect([d.approachFrom, d.approachUntil, d.deadlineOn]).toEqual(["2027-03-23", "2027-04-22", "2027-05-28"]);
    expect(d.assumed).toHaveLength(6);
    expect(deadlines("fair", "2027-06-21", { fair_lead_days: 60 }).approachFrom).toBe("2027-04-22");
    expect(deadlines("inauguration", null, {}).deadlineOn).toBeNull();
    expect(deadlines("public_purchase", "2027-01-10", {})).toMatchObject({ deadlineOn: "2027-01-10", approachFrom: null });
    expect(deadlines("ad_lead", "2027-01-10", {}).deadlineOn).toBeNull();
  });
  it("prioriza intenção e momento, e rebaixa o que passou", () => {
    const base = { factLevel: "hypothesis" as const, sourceUrl: null, score: null, confidence: null };
    const now = priority({ ...base, kind: "inauguration", occursOn: "2027-02-10" }, "2027-01-05");
    expect(now).toBeGreaterThan(priority({ ...base, kind: "news", occursOn: "2027-02-10" }, "2027-01-05"));
    expect(now).toBeGreaterThan(priority({ ...base, kind: "inauguration", occursOn: "2027-01-01" }, "2027-01-05"));
    expect(priority({ ...base, kind: "inauguration", occursOn: "2027-02-10", zone: "leste" }, "2027-01-05", {}, { priority_zones: ["Zona leste"] })).toBe(now + 5);
  });
  it("sem evidência suficiente (fato confirmado + link da fonte), a nota não chega a virar cluster A", () => {
    // Pedido do dono: pontuação alta sozinha não basta para A sem evidência real.
    const strong = { kind: "ad_lead" as const, occursOn: "2027-01-06", factLevel: "hypothesis" as const, sourceUrl: null, score: 100, confidence: 100, zone: "leste" };
    const strategy = { priority_zones: ["Zona leste"] };
    expect(priority(strong, "2027-01-05", {}, strategy)).toBeLessThan(70); // sem fato confirmado + fonte, trava abaixo de A mesmo com nota/intenção máximas
    const withEvidence = priority({ ...strong, factLevel: "confirmed", sourceUrl: "https://exemplo.invalid/fonte" }, "2027-01-05", {}, strategy);
    expect(withEvidence).toBeGreaterThanOrEqual(70); // com evidência real, pode virar A
  });
  it("ocasião comprovada (factLevel confirmed) chega a A mesmo sem intenção de compra declarada nem produto identificado", () => {
    // Pedido do dono (03/01/2027): factLevel é sobre o FATO/ocasião, não sobre ter dito que vai comprar brindes.
    const exhibiting = { kind: "exhibiting" as const, occursOn: "2027-02-20", factLevel: "confirmed" as const,
      sourceUrl: "https://exemplo.invalid/feira", score: 85, confidence: null };
    expect(priority(exhibiting, "2027-01-05")).toBeGreaterThanOrEqual(70);
  });
  it("compatibilidade de produto (score) nunca é requisito nem penalidade — mesma ocasião, nota igual com qualquer score", () => {
    // Revisão completa da classificação ABC (pedido do dono, 03/01/2027): remove compatibilidade de
    // produto como requisito obrigatório ou componente negativo. Antes, score baixo travava abaixo de A
    // (ex. Fibrasa); agora o score não entra na conta de jeito nenhum, nem para cima nem para baixo.
    const base = { kind: "exhibiting" as const, occursOn: "2027-02-20", factLevel: "confirmed" as const,
      sourceUrl: "https://exemplo.invalid/feira", confidence: null };
    const comScoreAlto = priority({ ...base, score: 85 }, "2027-01-05");
    const comScoreBaixo = priority({ ...base, score: 20 }, "2027-01-05");
    const semScore = priority({ ...base, score: null }, "2027-01-05");
    expect(comScoreAlto).toBe(comScoreBaixo);
    expect(comScoreAlto).toBe(semScore);
    expect(comScoreBaixo).toBeGreaterThanOrEqual(70); // ocasião confirmada + fonte já basta para A
  });
  it("hasSufficientEvidence não depende de score: só fato confirmado + fonte (licitação também exige prazo)", () => {
    expect(hasSufficientEvidence({ kind: "sponsor", occursOn: null, factLevel: "confirmed", sourceUrl: "https://exemplo.invalid/x" })).toBe(true);
    expect(hasSufficientEvidence({ kind: "sponsor", occursOn: null, factLevel: "hypothesis", sourceUrl: "https://exemplo.invalid/x" })).toBe(false);
    expect(hasSufficientEvidence({ kind: "sponsor", occursOn: null, factLevel: "confirmed", sourceUrl: null })).toBe(false);
  });
  it("licitação (public_purchase) sem prazo de propostas confirmado não é oportunidade pronta, mesmo com fato+fonte", () => {
    // Pedido do dono (03/01/2027): licitação sem occursOn (fim das propostas) não pode virar A.
    const semPrazo = { kind: "public_purchase" as const, occursOn: null, factLevel: "confirmed" as const, sourceUrl: "https://exemplo.invalid/edital", score: null, confidence: null };
    expect(hasSufficientEvidence(semPrazo)).toBe(false);
    expect(priority(semPrazo, "2027-01-05")).toBeLessThan(70);
    const comPrazo = { ...semPrazo, occursOn: "2027-03-01" };
    expect(hasSufficientEvidence(comPrazo)).toBe(true);
    expect(priority(comPrazo, "2027-01-05")).toBeGreaterThanOrEqual(70);
  });
  it("recorrência: ocasião que tende a se repetir (patrocínio, feira, franquia) pontua mais que evento de uma vez só", () => {
    const base = { occursOn: "2027-02-20", factLevel: "confirmed" as const, sourceUrl: "https://exemplo.invalid/x", score: null, confidence: null };
    const recorrente = priority({ ...base, kind: "sponsor" }, "2027-01-05");
    const unico = priority({ ...base, kind: "anniversary" }, "2027-01-05");
    expect(recorrente).toBeGreaterThan(unico);
  });
  it("marca como ambíguo o parecido na mesma ocasião, sem juntar", () => {
    const known = [{ kind: "inauguration", company_name: "Padaria Alfa", company_document: null, occurs_on: "2099-06-20", dedupe_key: dedupeKey(signal()) }];
    expect(ambiguity(signal(), known)).toBeNull(); // mesmo sinal: o índice único resolve
    expect(ambiguity(signal({ occursOn: "2099-06-22" }), known)).toContain("Padaria Alfa");
    expect(ambiguity(signal({ companyName: "Padaria Alfa Matriz" }), known)).not.toBeNull();
    expect(ambiguity(signal({ occursOn: "2099-09-01" }), known)).toBeNull();
    expect(ambiguity(signal({ kind: "launch" }), known)).toBeNull();
  });
  it("findSimilar devolve o registro batido (para juntar evidências de fontes diferentes), não só um aviso", () => {
    const known = [{ kind: "inauguration", company_name: "Padaria Alfa", company_document: null, occurs_on: "2099-06-20", dedupe_key: dedupeKey(signal()) }];
    expect(findSimilar(signal(), known)).toBeNull(); // mesma chave: é o mesmo sinal, não "similar"
    expect(findSimilar(signal({ occursOn: "2099-06-22" }), known)).toEqual(known[0]);
    expect(findSimilar(signal({ occursOn: "2099-09-01" }), known)).toBeNull();
  });
});

describe("calendário e entradas", () => {
  it("só confirma o que tem dia e fonte lidos; o resto fica sem dia", () => {
    expect(new Set(BASE_EVENTS.map((e) => e.name)).size).toBe(BASE_EVENTS.length);
    for (const name of Object.keys(CONFIRMED)) expect(BASE_EVENTS.some((e) => e.name === name), name).toBe(true);
    for (const e of BASE_EVENTS) {
      if (e.date_status === "confirmed") expect(e.starts_on && e.source_url && Number(e.starts_on.slice(5, 7)) === e.month, e.name).toBeTruthy();
      else expect([e.starts_on, e.ends_on], e.name).toEqual([null, null]);
    }
    expect(BASE_EVENTS.find((e) => e.name === "CCXP")?.date_status).toBe("estimated");
    expect(prospectFrom({ year: 2027, month: 3, starts_on: null, lead_days: 75 })).toEqual({ date: "2026-12-16", approximate: true });
  });
  it("extrai empresa de RSS só quando o título deixa claro", () => {
    const rss = `<rss><channel>
      <item><title>Mercado Beta inaugura loja na zona leste</title><link>https://n.invalid/1</link><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>Inauguração movimenta o bairro</title><link>https://n.invalid/2</link></item>
      <item><title>Previsão do tempo</title></item></channel></rss>`;
    const out = extractCandidates(feedItems("rss", rss, "https://n.invalid/feed", {}), { name: "Jornal" });
    expect(out).toMatchObject({ matched: 2, unnamed: 1 });
    expect(out.candidates).toMatchObject([{ kind: "inauguration", companyName: "Mercado Beta", publishedOn: "2026-12-25", occursOn: null }]);
  });
  it("importa planilha recusando linhas inválidas", () => {
    const out = rowsToSignals([["Empresa", "Descrição", "Tipo", "Data", "CNPJ"],
      ["Gama", "Convenção anual", "Convenção", "10/03/2027", "11.222.333/0001-81"],
      ["Delta", "Algo", "inexistente", "", ""], ["Épsilon", "Lead", "ad_lead", "", ""]]);
    expect(out.items).toMatchObject([{ kind: "convention", occursOn: "2027-03-10", companyDocument: "11222333000181" }]);
    expect(out.errors).toHaveLength(2);
    expect(() => rowsToSignals([["Nome"]])).toThrow();
  });
  it("não inventa preço e avisa sobre observação antiga", () => {
    const list = recommendations([{ competitor_id: "a", kind: "product", price_cents: null, observed_at: "2026-12-20" },
      { competitor_id: "a", kind: "ad", price_cents: null, observed_at: "2026-01-01" }], "2026-12-25");
    expect(list.map((r) => r.text).join(" ")).toContain("não estime");
    expect(list.map((r) => r.text).join(" ")).toContain("mais de 90 dias");
    expect(recommendations([], "2026-12-25")).toEqual([]);
  });
});

describe("fonte -> sinal -> dedupe -> aceite (PGlite)", () => {
  let pg: PGlite, ws: string, user: string;
  beforeAll(async () => {
    pg = await freshDb();
    ({ ws, user } = await seedWorkspace(pg, "radar"));
    await pg.query("insert into funnel_stages (workspace_id, name, position, kind) values ($1, 'Nova', 1, 'open')", [ws]);
  }, 120_000);
  const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
  const workspace = () => ({ id: ws, timezone: "America/Sao_Paulo", commercial_rules: {} });
  const source = async (allowed: boolean, enabled: boolean, name: string) => (await q<{ id: string }>(
    "insert into signal_sources (workspace_id,kind,name,url,collection_allowed,enabled) values ($1,'rss',$2,'https://n.invalid/feed',$3,$4) returning id",
    [ws, name, allowed, enabled]))[0].id;
  const rss = async () => ({ url: "https://n.invalid/feed",
    text: "<rss><item><title>Clínica Zeta inaugura unidade em Itaquera</title><link>https://n.invalid/z</link></item></rss>" });

  it("respeita permissão e interruptor", async () => {
    const off = await source(false, true, "sem permissão"), stopped = await source(true, false, "desligada");
    const db = pgClient(pg);
    const never = async () => { throw new Error("não deveria buscar"); };
    expect((await runSignalSource(db, ws, off, { manual: true, get: never })).status).toBe("skipped");
    expect((await runSignalSource(db, ws, stopped, { get: never })).status).toBe("skipped");
    await schedule(db);
    expect(await q("select 1 from jobs where kind='intel.collect'")).toHaveLength(0);
    await source(true, true, "ligada");
    await schedule(db);
    await schedule(db);
    expect(await q("select 1 from jobs where kind='intel.collect'")).toHaveLength(1);
  });

  it("coleta, não duplica, revisa e vira oportunidade", async () => {
    const db = pgClient(pg);
    const id = await source(true, true, "Jornal");
    expect((await runSignalSource(db, ws, id, { get: rss })).status).toBe("ok");
    expect((await runSignalSource(db, ws, id, { get: rss })).status).toBe("ok");
    const found = await q<{ id: string; status: string; priority: number; confidence: number; source_id: string }>(
      "select id,status,priority,confidence,source_id from signals where company_name='Clínica Zeta'");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ status: "needs_review", confidence: 40, source_id: id });
    expect(found[0].priority).toBeGreaterThan(0);
    // Fora do lote enquanto não revisado.
    expect(await acceptBatch(db, workspace(), user, [found[0].id])).toMatchObject({ accepted: 0, skipped: 1 });
    expect(await approveReview(db, ws, found[0].id, user)).toBe(true);
    expect(await acceptBatch(db, workspace(), user, [found[0].id])).toMatchObject({ accepted: 1 });
    const [done] = await q<{ status: string; opportunity_id: string; history: { action: string }[] }>(
      "select status,opportunity_id,history from signals where id=$1", [found[0].id]);
    expect(done.status).toBe("accepted");
    expect(done.opportunity_id).toBeTruthy();
    expect(done.history.map((h) => h.action)).toEqual(["needs_review", "validated", "accepted"]);
    expect((await acceptSignal(db, workspace(), user, found[0].id)).status).toBe("gone");
  });

  it("deixa a falha visível e bloqueio desativa a fonte", async () => {
    const db = pgClient(pg);
    const id = await source(true, true, "instável");
    await runSignalSource(db, ws, id, { get: async () => { throw new Error("Resposta HTTP 500."); } });
    expect((await q("select health,last_error from signal_sources where id=$1", [id]))[0]).toEqual({ health: "error", last_error: "Resposta HTTP 500." });
    await runSignalSource(db, ws, id, { manual: true, get: async () => { throw new BlockedError("robots"); } });
    expect((await q("select health,next_run_at from signal_sources where id=$1", [id]))[0]).toEqual({ health: "disabled", next_run_at: null });
    await runSignalSource(db, ws, id, { manual: true, get: rss });
    expect((await q("select health,last_error from signal_sources where id=$1", [id]))[0]).toEqual({ health: "ok", last_error: null });
  });

  it("parecido com fonte diferente consolida na mesma oportunidade, sem criar um segundo sinal (pedido do dono, 03/01/2027)", async () => {
    const db = pgClient(pg);
    await saveSignals(db, ws, [signal({ companyName: "Havan", occursOn: "2099-08-10", sourceUrl: "https://a.com.br/havan1", evidence: "Matéria A" })]);
    const result = await storeSignals(db, ws, [signal({ companyName: "Havan", occursOn: "2099-08-12", sourceUrl: "https://b.com.br/havan2", evidence: "Matéria B" })]);
    expect(result).toEqual({ added: 0, review: 0, consolidated: 1 }); // não cria segundo sinal
    const rows = await q<{ evidence: string; history: { action: string }[] }>(
      "select evidence,history from signals where company_name='Havan'");
    expect(rows).toHaveLength(1); // uma única oportunidade, não duas
    expect(rows[0].evidence).toContain("Matéria A");
    expect(rows[0].evidence).toContain("Matéria B");
    expect(rows[0].evidence).toContain("https://b.com.br/havan2"); // evidência nova cita a própria fonte
    expect(rows[0].history.some((h) => h.action === "consolidation")).toBe(true);
  });
  it("não consolida em cima de decisão comercial manual já tomada (aceito/descartado)", async () => {
    const db = pgClient(pg);
    await saveSignals(db, ws, [signal({ companyName: "Havan Decidida", occursOn: "2099-08-10", sourceUrl: "https://a.com.br/havan1", evidence: "Matéria A" })]);
    const [first] = await q<{ id: string }>("select id from signals where company_name='Havan Decidida'");
    await dismissSignal(db, ws, first.id, "Fora do perfil", user);
    const result = await storeSignals(db, ws, [signal({ companyName: "Havan Decidida", occursOn: "2099-08-12", sourceUrl: "https://b.com.br/havan2", evidence: "Matéria B" })]);
    expect(result.consolidated).toBe(0); // decisão manual não é sobrescrita
    const old = (await q<{ evidence: string; status: string }>("select evidence,status from signals where id=$1", [first.id]))[0];
    expect(old).toEqual({ evidence: "Matéria A", status: "dismissed" }); // intocada
  });
  it("reclassifica quando a investigação complementar confirma a ocasião, preservando a classificação anterior no histórico", async () => {
    const db = pgClient(pg);
    await saveSignals(db, ws, [signal({ companyName: "Confirma SA", factLevel: "hypothesis", score: null, sourceUrl: null, evidence: "Boato inicial" })]);
    const [before] = await q<{ id: string; fact_level: string; priority: number }>(
      "select id,fact_level,priority from signals where company_name='Confirma SA'");
    const result = await reclassifyAfterConfirmation(db, ws, before.id, user, { summary: "Confirmado no site oficial do evento.",
      occasionConfirmed: true, occursOn: "2099-09-01", sourceUrl: "https://evento.com.br/oficial" });
    expect(result.reclassified).toBe(true);
    expect(result.before).toMatchObject({ factLevel: "hypothesis" });
    const [after] = await q<{ fact_level: string; priority: number; occurs_on: string | Date; source_url: string; evidence: string;
      history: { action: string; note?: string }[] }>("select fact_level,priority,occurs_on,source_url,evidence,history from signals where id=$1", [before.id]);
    expect(after.fact_level).toBe("confirmed");
    expect(after.source_url).toBe("https://evento.com.br/oficial");
    expect(new Date(after.occurs_on).toISOString().slice(0, 10)).toBe("2099-09-01");
    expect(after.evidence).toContain("Boato inicial");
    expect(after.evidence).toContain("Confirmado no site oficial");
    expect(after.priority).toBeGreaterThan(before.priority);
    expect(after.history.some((h) => h.action === "reclassification" && h.note?.includes("hypothesis"))).toBe(true);
  });
  it("investigação que não confirma a ocasião só registra no histórico, não reclassifica", async () => {
    const db = pgClient(pg);
    await saveSignals(db, ws, [signal({ companyName: "Sem Confirmação SA" })]);
    const [before] = await q<{ id: string; fact_level: string }>("select id,fact_level from signals where company_name='Sem Confirmação SA'");
    const result = await reclassifyAfterConfirmation(db, ws, before.id, user, { summary: "Não encontrei nenhuma fonte oficial.", occasionConfirmed: false });
    expect(result.reclassified).toBe(false);
    const [after] = await q<{ fact_level: string }>("select fact_level from signals where id=$1", [before.id]);
    expect(after.fact_level).toBe(before.fact_level);
  });
  it("não reclassifica sinal com decisão comercial manual já tomada", async () => {
    const db = pgClient(pg);
    await saveSignals(db, ws, [signal({ companyName: "Já Decidida SA" })]);
    const [row] = await q<{ id: string }>("select id from signals where company_name='Já Decidida SA'");
    await dismissSignal(db, ws, row.id, "Fora do perfil", user);
    const result = await reclassifyAfterConfirmation(db, ws, row.id, user, { summary: "Confirmado.", occasionConfirmed: true, occursOn: "2099-09-01", sourceUrl: "https://x.com.br" });
    expect(result.reclassified).toBe(false);
    const [after] = await q<{ fact_level: string; status: string }>("select fact_level,status from signals where id=$1", [row.id]);
    expect(after.status).toBe("dismissed");
  });
  it("parecido vai para revisão, descartado não volta, vencido expira e antigo é revalidado", async () => {
    const db = pgClient(pg);
    expect(await saveSignals(db, ws, [signal(), signal()])).toBe(1);
    expect(await storeSignals(db, ws, [signal({ occursOn: "2099-06-21" })])).toEqual({ added: 1, review: 1, consolidated: 0 });
    const [first] = await q<{ id: string }>("select id from signals where dedupe_key=$1", [dedupeKey(signal())]);
    expect(await dismissSignal(db, ws, first.id, "Fora do perfil", user)).toBe(true);
    expect(await saveSignals(db, ws, [signal()])).toBe(0);
    expect((await q("select status,dismiss_reason from signals where id=$1", [first.id]))[0]).toEqual({ status: "dismissed", dismiss_reason: "Fora do perfil" });
    // Feedback do dono: registra no histórico, nunca muda o status (aqui "dismissed" continua "dismissed").
    expect(await recordFeedback(db, ws, first.id, user, "Classificação incorreta", "era concorrente")).toBe(true);
    const [withFeedback] = await q<{ status: string; history: { action: string; note?: string }[] }>(
      "select status,history from signals where id=$1", [first.id]);
    expect(withFeedback.status).toBe("dismissed");
    expect(withFeedback.history.at(-1)).toMatchObject({ action: "feedback", note: "Classificação incorreta: era concorrente" });
    expect(await recentFeedback(db, ws, 5)).toMatchObject([{ note: "Classificação incorreta: era concorrente" }]);

    // Enriquecimento preliminar: só registra no histórico, nunca cria empresa/contato nem muda status.
    expect(await previewContacts(db, ws, first.id, user,
      [{ channel: "site", value: "https://www.exemplo.com.br", verified: false }])).toBe(true);
    const [withPreview] = await q<{ status: string; company_id: string | null; history: { action: string; note?: string }[] }>(
      "select status,company_id,history from signals where id=$1", [first.id]);
    expect(withPreview.status).toBe("dismissed");
    expect(withPreview.company_id).toBeNull();
    expect(JSON.parse(withPreview.history.at(-1)!.note!)).toEqual([{ channel: "site", value: "https://www.exemplo.com.br", verified: false }]);

    // Investigação complementar: também só registra no histórico, nunca muda status nem cluster sozinha.
    expect(await previewConfirmation(db, ws, first.id, user, "Participação confirmada no site do evento.")).toBe(true);
    const [withConfirmation] = await q<{ status: string; history: { action: string; note?: string }[] }>(
      "select status,history from signals where id=$1", [first.id]);
    expect(withConfirmation.status).toBe("dismissed");
    expect(withConfirmation.history.at(-1)).toMatchObject({ action: "confirmation", note: "Participação confirmada no site do evento." });

    await saveSignals(db, ws, [signal({ companyName: "Vencida", occursOn: "2020-01-01" }),
      signal({ companyName: "Antiga", kind: "news", occursOn: null }), signal({ companyName: "Cliente", kind: "inbound", occursOn: "2020-01-01" })]);
    await q("update signals set collected_at = now() - interval '200 days' where company_name='Antiga'");
    expect(await refreshSignals(db, ws)).toMatchObject({ expired: 1, stale: 1 });
    expect((await q("select company_name,status from signals where company_name in ('Vencida','Antiga','Cliente') order by 1"))).toEqual([
      { company_name: "Antiga", status: "needs_review" }, { company_name: "Cliente", status: "new" }, { company_name: "Vencida", status: "expired" }]);
    expect(await refreshSignals(db, ws)).toMatchObject({ expired: 0, stale: 0 });
  });

  it("agentes usam só ferramentas permitidas e não transformam empresa em lead", async () => {
    const before = await q("select 1 from opportunities");
    for (const handler of agents) {
      const ctx = {
        db: pgClient(pg), workspaceId: ws, workspace: { ...workspace(), name: "radar" }, settings: { priority_zones: ["Zona leste"] },
        tool: async <T>(name: string, fn: () => Promise<T>) => {
          expect(denial(handler.agent, name, { autonomy: "draft", disabled_tools: [], manual: false }), name).toBeNull();
          return fn();
        },
      } as unknown as AgentContext;
      expect((await handler.run(ctx, {})).summary).toBeTruthy();
    }
    expect(await q("select 1 from opportunities")).toHaveLength(before.length);
  });

  it("importa o calendário uma vez e copia o ano só com o mês", async () => {
    const db = pgClient(pg);
    expect(await importBase(db, ws)).toBe(BASE_EVENTS.length);
    expect(await importBase(db, ws)).toBe(0);
    expect(await copyYear(db, ws, 2027)).toBe(BASE_EVENTS.length);
    expect(await q("select 1 from calendar_events where year=2028 and (starts_on is not null or date_status<>'estimated')")).toHaveLength(0);
  });
});
