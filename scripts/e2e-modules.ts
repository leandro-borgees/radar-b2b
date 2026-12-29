/** Cenário 2 (radar). Roda na operação A. */
import { approachBy } from "@/modules/radar/deadline";
import { ingest, type Scope } from "@/modules/radar/ingest";
import { admin, check, count, eq, ok, rows, wrote } from "./e2e-lib";
import { oneRow, type Op } from "./e2e-setup";

export async function radar(op: Op) {
  const { owner, sales } = op.u;
  const ws = op.ws, tag = op.runId.slice(4);
  const company = async (name: string, domain: string) =>
    (await wrote(sales.db.from("companies").insert({ workspace_id: ws, name, domain }).select("id"))).id;
  const known = await company(`Alfa Metais ${tag}`, `alfa-${tag}.example.invalid`);
  const guarded = await company(`Gama Textil ${tag}`, `gama-${tag}.example.invalid`);
  await wrote(owner.db.from("protected_accounts").insert({
    workspace_id: ws, partner_id: op.partnerId, company_name: `Gama Textil ${tag}`, domain: `gama-${tag}.example.invalid`,
  }).select("id"));

  const year = new Date().getUTCFullYear() + 1;
  const scope: Scope = { db: sales.db, workspaceId: ws, timezone: op.timezone, rules: op.rules, ownerId: sales.id };
  const exhibitors = [
    { company: "Razão diferente, mesmo domínio", domain: `alfa-${tag}.example.invalid`, booth: "A1" },
    { company: `Beta Logistica ${tag}`, domain: `beta-${tag}.example.invalid` },
    { company: `Gama Textil ${tag}`, domain: `gama-${tag}.example.invalid` },
    // Nome contido no de uma empresa existente: vai para revisão humana.
    { company: `Alfa Metais ${tag} Nordeste` },
  ];
  const run = (startsOn: string) => {
    const event = { name: `Feira E2E ${tag}`, startsOn, endsOn: startsOn };
    return ingest(scope, { events: [event], exhibitors }, event, true);
  };
  const totals = async () => Promise.all(["events", "companies", "participations", "opportunities", "match_reviews"]
    .map((t) => count(admin, t, { workspace_id: ws })));

  const first = `${year}-06-10`, moved = `${year}-07-15`;
  const initial = await run(first);
  const event = await oneRow<{ id: string; date_changed_at: string | null }>("events", { workspace_id: ws });
  const radarOpps = () => rows<{ company_id: string; approach_by: string | null }>(
    admin.from("opportunities").select("company_id,approach_by").eq("workspace_id", ws).eq("event_id", event.id));

  await check("2 ingestão sem erros, empresa existente vinculada pelo domínio", async () => {
    eq([initial.errors, initial.first_error], [0, ""]);
    eq(initial.companies_new, 1, "empresas novas");
    eq(await count(admin, "participations", { workspace_id: ws, company_id: known }), 1, "participação da existente");
  });
  await check("2 carteira da parceira não bloqueia: gera oportunidade", async () => {
    eq(initial.blocked, 0, "bloqueadas");
    eq(await count(admin, "participations", { workspace_id: ws, company_id: guarded }), 1);
    eq(await count(admin, "opportunities", { workspace_id: ws, company_id: guarded }), 1);
  });
  await check("2 nome parecido vai para revisão, sem fundir", () => eq(initial.reviews, 1));
  await check("2 prazo de abordagem calculado", async () => {
    const list = await radarOpps();
    eq(list.length, 3, "oportunidades do radar");
    const want = approachBy({ eventStart: first, rules: op.rules }).date;
    ok(list.every((o) => o.approach_by === want), `esperado ${want}: ${JSON.stringify(list)}`);
  });
  await check("2 reexecução não duplica", async () => {
    const before = await totals();
    const again = await run(first);
    eq([again.errors, again.date_changes, again.participations_new, again.opportunities_new, again.companies_new], [0, 0, 0, 0, 0]);
    eq(await totals(), before, "contagens");
  });
  await check("2 mudança de data sinalizada e prazo recalculado", async () => {
    const before = await totals();
    const changed = await run(moved);
    eq([changed.errors, changed.date_changes], [0, 1]);
    ok((await oneRow<{ date_changed_at: string | null }>("events", { id: event.id })).date_changed_at, "sem sinalização");
    const want = approachBy({ eventStart: moved, rules: op.rules }).date;
    ok((await radarOpps()).every((o) => o.approach_by === want), `prazo não virou ${want}`);
    eq(await totals(), before, "contagens");
  });
}
