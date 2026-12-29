/** Leitura e gravação do atendimento. Sem select embutido (testável) e sempre filtrado por workspace. */
import { promptGuidance } from "@/modules/learning/texts";
import { writeCosts } from "@/modules/sales/quoting";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { advanceStage, createOpportunity, isProtected, upsertCompany, upsertContact } from "@/modules/crm/service";
import { loadCatalog as loadCommercialCatalog } from "@/modules/kits/catalog";
import { leadDays, tierPrice, tiersOf } from "@/modules/kits/rules";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { isOption, NO_EXTRAS, productOption, stockWarnings, type Option } from "@/modules/sales/briefing";
import { addDays, forecastDays } from "@/modules/sales/pricing";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { inboundSince, slaState, type SlaState } from "@/modules/scoring/sla";
import { backfillResponse } from "./response";
import { assessReply, type Review } from "./review";
import { activeSkill, traced } from "@/modules/skills/active";
import { askCounts, askedBefore, fieldLabel, qualify, type Ai, type CatalogProduct, type AiOutput, type Fields, type Key, type Kit, type Knowledge, type Qualification, type QualifyInput, type Recommendations } from "./rules";

const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const iso = (v: string | Date) => new Date(v).toISOString();
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);

export type Opp = {
  id: string; title: string; signal: string; signal_reason: string | null; dedupe_key: string | null; stage_id: string;
  company_id: string | null; contact_id: string | null; inbound_at: string | null; first_response_at: string | null;
  first_origin: { channel?: string } | null; desired_delivery: string | null; quantity: number | null; occasion: string | null; created_at: string;
  delivery_destination?: string | null;
};
/** Situações em que o cliente de fato recebeu (ou, em simulação, receberia) a mensagem. */
export const SENT = ["accepted", "sent", "delivered", "read", "received", "recorded"];
const OPP_COLS = "id,title,signal,signal_reason,dedupe_key,stage_id,company_id,contact_id,inbound_at,first_response_at,first_origin,desired_delivery,quantity,occasion,created_at";

export type Conversation = {
  id: string; contact_id: string | null; opportunity_id: string | null; phone: string; status: string;
  last_inbound_at: string | null; referral: unknown;
};
const CONV_COLS = "id,contact_id,opportunity_id,phone,status,last_inbound_at,referral";

export type Saved = {
  data: { ai?: AiOutput | null; skill?: Qualification["skill"]; intent?: string | null; fields?: Fields; operator?: Partial<Record<Key, string>>; recommendations?: Recommendations; nextAction?: string; source?: string; knowledgeIds?: string[]; review?: Review };
  missing: string[]; summary: string | null; suggested_reply: string | null; needs_human: boolean;
  handoff_reason: string | null; updated_at: string;
};

export async function loadLead(db: SupabaseClient, ws: string, opportunityId: string) {
  const opp = must(await db.from("opportunities").select("*").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle()) as Opp | null;
  if (!opp) return null;
  const linked = must(await db.from("conversations").select(CONV_COLS).eq("workspace_id", ws).eq("opportunity_id", opp.id)) as Conversation[];
  const loose = opp.contact_id
    ? (must(await db.from("conversations").select(CONV_COLS).eq("workspace_id", ws).eq("contact_id", opp.contact_id).is("opportunity_id", null)) as Conversation[])
    : [];
  const conversations = [...linked, ...loose];
  const messages = conversations.length
    ? (must(await db.from("messages").select("id,body,direction,created_at,conversation_id,media").eq("workspace_id", ws)
        .in("conversation_id", conversations.map((c) => c.id)).eq("direction", "in").order("created_at", { ascending: false }).limit(30)) as
        { id: string; body: string | null; created_at: string; conversation_id: string; media?: { email_from?: string } | null }[]).reverse()
    : [];
  const request = must(await db.from("quote_requests").select("id,name,company_name,quantity,city,needed_by,description,product_id,created_at")
    .eq("workspace_id", ws).eq("opportunity_id", opp.id).order("created_at", { ascending: false }).limit(1).maybeSingle()) as
    { id: string; name: string; company_name: string | null; quantity: number | null; city: string | null; needed_by: unknown; description: string | null; product_id: string | null } | null;
  const forms = must(await db.from("activities").select("body").eq("workspace_id", ws).eq("opportunity_id", opp.id).eq("kind", "lead_form").limit(3)) as
    { body: string | null }[];
  const contact = opp.contact_id
    ? (must(await db.from("contacts").select("name,phone,whatsapp_permission").eq("workspace_id", ws).eq("id", opp.contact_id).maybeSingle()) as
        { name: string; phone: string | null; whatsapp_permission: string } | null)
    : null;
  const company = opp.company_id
    ? (must(await db.from("companies").select("name").eq("workspace_id", ws).eq("id", opp.company_id).maybeSingle()) as { name: string } | null)
    : null;
  const sent = conversations.length
    ? (must(await db.from("messages").select("body,created_at").eq("workspace_id", ws).in("conversation_id", conversations.map((c) => c.id))
        .eq("direction", "out").in("status", SENT).order("created_at", { ascending: false }).limit(20)) as { body: string | null; created_at: string }[])
    : [];
  // Só conta a pergunta que o cliente já teve chance de responder (lista da mais nova para a mais antiga).
  const answerable = sent.filter((m) => messages.length && Date.parse(m.created_at) < Date.parse(messages.at(-1)!.created_at)).map((m) => m.body);
  const files = must(await db.from("attachments").select("id").eq("workspace_id", ws).eq("opportunity_id", opp.id).limit(1)) as { id: string }[];
  // Só imagem ou documento contam; o campo `media` também guarda metadados de e-mail.
  const hasFile = files.length > 0 || messages.some((m) => ["image", "document"].includes((m.media as { kind?: string } | null)?.kind ?? ""));
  const texts = [request?.description, ...forms.map((f) => f.body), ...messages.map((m) => m.body)].filter((t): t is string => !!t);
  const fixes = must(await db.from("activities").select("body,occurred_at").eq("workspace_id", ws).eq("opportunity_id", opp.id)
    .eq("kind", "correction").order("occurred_at").limit(100)) as { body: string | null; occurred_at: string }[];
  const last = (label: string) => fixes.filter((a) => a.body?.includes(label)).map((a) => Date.parse(a.occurred_at)).at(-1);
  const corrected = { needed_by: last("Entrega desejada:"), destination: last("Destino:") };
  return { opp, corrected, conversations, messages, request, texts, contact, company, hasFile, asked: askedBefore(sent.map((m) => m.body)),
    askCounts: askCounts(answerable), lastAsked: Object.keys(askCounts(answerable.slice(0, 1))) as Key[] };
}
export type Lead = NonNullable<Awaited<ReturnType<typeof loadLead>>>;

/** Só colunas que podem chegar ao comprador ou ajudar o operador: custo e margem nunca são lidos. */
export async function loadCatalog(db: SupabaseClient, ws: string, rules: Record<string, number> = {}): Promise<{ catalog: CatalogProduct[]; kits: Kit[] }> {
  const products = must(await db.from("products").select("id,name,category_id,description,min_quantity")
    .eq("workspace_id", ws).eq("published", true).eq("available", true).order("name").limit(500)) as Omit<CatalogProduct, "price_tiers">[];
  const prices = must(await db.from("product_commercials").select("product_id,price_tiers,supplier_lead_days,art_days,personalization_days")
    .eq("workspace_id", ws).limit(1000)) as
    { product_id: string; price_tiers: unknown; supplier_lead_days: number | null; art_days: number | null; personalization_days: number | null }[];
  const kits = must(await db.from("kits").select("id,name,occasion,tier,items").eq("workspace_id", ws).eq("active", true).order("name").limit(200)) as Kit[];
  const byProduct = new Map(prices.map((p) => [p.product_id, p]));
  const supplies = await db.from("product_supply").select("product_id,kind").eq("workspace_id", ws).limit(1000);
  // Sem a migração 0043, tudo é produto.
  if (supplies.error && !missingTable(supplies.error)) throw new Error(supplies.error.message);
  const kinds = new Map(((supplies.data ?? []) as { product_id: string; kind: CatalogProduct["kind"] }[]).map((s) => [s.product_id, s.kind]));
  return { catalog: products.map((p) => {
    const c = byProduct.get(p.id);
    return { ...p, kind: kinds.get(p.id) ?? "product", price_tiers: tiersOf(c?.price_tiers), lead_days: c ? leadDays(c as never, rules) : null };
  }), kits };
}

/** Só o que é público e aprovado. */
export async function loadKnowledge(db: SupabaseClient, ws: string): Promise<Knowledge[]> {
  return must(await db.from("knowledge_entries").select("id,topic,question,answer").eq("workspace_id", ws)
    .eq("audience", "public").gte("approved_at", "1970-01-01").order("topic").limit(200)) as Knowledge[];
}

export async function loadSaved(db: SupabaseClient, ws: string, opportunityId: string) {
  return must(await db.from("lead_qualifications").select("data,missing,summary,suggested_reply,needs_human,handoff_reason,updated_at")
    .eq("workspace_id", ws).eq("opportunity_id", opportunityId).maybeSingle()) as Saved | null;
}

export function buildInput(lead: Lead, catalog: CatalogProduct[], kits: Kit[], knowledge: Knowledge[], operator: Partial<Record<Key, string>>,
  timezone: string): QualifyInput {
  const r = lead.request;
  return {
    today: today(timezone), texts: lead.texts, operator, catalog, kits, knowledge, name: r?.name ?? null, asked: lead.asked, askCounts: lead.askCounts, lastAsked: lead.lastAsked, hasFile: lead.hasFile,
    form: r ? {
      responsible: r.name, company: r.company_name, quantity: r.quantity ? String(r.quantity) : null, destination: r.city,
      needed_by: day(r.needed_by), product: catalog.find((p) => p.id === r.product_id)?.name ?? null,
    } : {},
    record: {
      company: lead.company?.name, responsible: lead.contact?.name && !/^\+?\d+$/.test(lead.contact.name) ? lead.contact.name : null,
      quantity: lead.opp.quantity ? String(lead.opp.quantity) : null, occasion: lead.opp.occasion, needed_by: day(lead.opp.desired_delivery), destination: lead.opp.delivery_destination,
    },
  };
}

export async function saveQualification(db: SupabaseClient, ws: string, lead: Lead, q: Qualification,
  operator: Partial<Record<Key, string>>, crm = true, admin: SupabaseClient = db, timezone = "America/Sao_Paulo") {
  // Só para a equipe: nada disto entra na resposta ao cliente.
  const review = assessReply(q, lead, today(timezone));
  must(await db.from("lead_qualifications").upsert({
    workspace_id: ws, opportunity_id: lead.opp.id,
    data: { ai: q.ai, skill: q.skill ?? null, intent: q.intent, fields: q.fields, operator, recommendations: q.recommendations, nextAction: q.nextAction, source: q.source, knowledgeIds: q.knowledgeIds, review },
    missing: q.missing, summary: q.summary, suggested_reply: q.suggestedReply, needs_human: q.needsHuman,
    handoff_reason: q.handoffReason, simulated: false, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id,opportunity_id" }));
  if (!crm) return;
  const since = inboundSince({ ...lead.opp, inbound_at: lead.opp.inbound_at && iso(lead.opp.inbound_at), created_at: iso(lead.opp.created_at) })
    ?? (lead.messages[0] ? iso(lead.messages[0].created_at) : null);
  if (!since) return;
  if (!lead.opp.inbound_at) must(await db.from("opportunities").update({ inbound_at: since }).eq("workspace_id", ws).eq("id", lead.opp.id).is("inbound_at", null));
  await backfillResponse(db, ws, lead.opp.id, lead.conversations.map((c) => c.id), since);
  // Etapa pelo mecanismo do funil: só avança, nunca em oportunidade fechada, em triagem ou protegida.
  const complete = (["product", "quantity", "needed_by"] as const).every((k) => q.fields[k]?.value);
  if (complete && !q.needsHuman) {
    await advanceStage(db, admin, ws, lead.opp.id, "Qualificada");
    return;
  }
  const answered = must(await db.from("opportunities").select("first_response_at").eq("workspace_id", ws).eq("id", lead.opp.id).single()) as
    { first_response_at: string | null };
  if (answered.first_response_at) await advanceStage(db, admin, ws, lead.opp.id, "Contato iniciado");
}

/** Fluxo completo. `step` permite ao agente registrar cada acesso como ferramenta. */
export async function qualifyLead(db: SupabaseClient, ws: string, opportunityId: string, o: {
  timezone: string; rules?: Record<string, number>; ai?: Ai; operator?: Partial<Record<Key, string>>;
  step?: <T>(tool: string, fn: () => Promise<T>) => Promise<T>;
  /** false = só salva a qualificação, sem tocar na oportunidade. */
  crm?: boolean;
  /** Cliente de servidor para o uso de Skill e as conversões do funil (as telas passam o service_role). */
  audit?: SupabaseClient;
}): Promise<Qualification | null> {
  const step = o.step ?? (<T>(_: string, fn: () => Promise<T>) => fn());
  const lead = await step("crm.read", () => loadLead(db, ws, opportunityId));
  if (!lead) return null;
  const { catalog, kits } = await step("catalog.read", () => loadCatalog(db, ws, o.rules));
  const knowledge = await step("knowledge.read", () => loadKnowledge(db, ws));
  // Correções do operador sobrevivem a novas execuções; campo apagado por ele volta a ser automático.
  const saved = await step("crm.read", () => loadSaved(db, ws, opportunityId));
  const operator = o.operator ?? saved?.data.operator ?? {};
  const skill = o.ai ? await activeSkill(db, ws, "qualificar-inbound") : null;
  const run = traced(o.audit ?? db, ws, skill, "attendance", o.ai);
  const q = await qualify({ ...buildInput(lead, catalog, kits, knowledge, operator, o.timezone), previousAi: saved?.data.ai,
    guidance: await promptGuidance(db, ws, "attendance") + (skill?.guidance ?? "") }, run.fn);
  q.skillFresh = !!run.used();
  // Sem resposta nova da IA, a saída guardada continua ligada à versão que a produziu.
  q.skill = run.used() ?? (q.ai ? saved?.data.skill ?? null : null);
  await step("qualification.save", () => saveQualification(db, ws, lead, q, operator, o.crm ?? true, o.audit ?? db, o.timezone));
  return q;
}

export type InboxRow = {
  type: "opportunity" | "conversation" | "request"; id: string; title: string; channel: string; since: string;
  respondedAt: string | null; sla: SlaState; needsHuman: boolean; reason: string | null; missing: string[] | null; closed: boolean;
};

const CHANNEL: Record<string, string> = {
  site: "Site", whatsapp: "WhatsApp", google_ads: "Anúncio (Google)", instagram_ads: "Anúncio (Instagram)",
  meta_ads: "Anúncio (Meta)", email: "E-mail", phone: "Telefone", marketplace: "Marketplace",
};
const channelOf = (o: Opp) => CHANNEL[o.first_origin?.channel ?? ""]
  ?? (/^ad_lead:/.test(o.dedupe_key ?? "") ? "Anúncio" : /^quote:/.test(o.dedupe_key ?? "") || o.signal === "quote_received" ? "Site" : "Não informado");

/** Uma linha por oportunidade, mais conversas e pedidos ainda sem oportunidade. */
export async function listInbox(db: SupabaseClient, ws: string, timezone: string, now = new Date()): Promise<InboxRow[]> {
  // Expediente e feriados configurados pela operação.
  const { calendar } = await loadEmailSettings(db, ws);
  // Só entradas: prospecção em massa não pode empurrar um lead sem resposta para fora da lista.
  const marked = await fetchAll<Opp>((a, b) => db.from("opportunities").select(OPP_COLS).eq("workspace_id", ws)
    .gte("inbound_at", "1970-01-01").order("id").range(a, b));
  const legacy = await fetchAll<Opp>((a, b) => db.from("opportunities").select(OPP_COLS).eq("workspace_id", ws)
    .is("inbound_at", null).in("signal", ["quote_received", "confirmed_interest", "public_request"]).order("id").range(a, b));
  const opps = [...marked, ...legacy];
  const stages = must(await db.from("funnel_stages").select("id,kind").eq("workspace_id", ws)) as { id: string; kind: string }[];
  const open = new Set(stages.filter((s) => s.kind === "open").map((s) => s.id));
  const quals: { opportunity_id: string; missing: string[]; needs_human: boolean; handoff_reason: string | null }[] = [];
  for (const ids of chunks(opps.map((o) => o.id), 100)) {
    quals.push(...must(await db.from("lead_qualifications").select("opportunity_id,missing,needs_human,handoff_reason")
      .eq("workspace_id", ws).in("opportunity_id", ids)) as typeof quals);
  }
  const convs = must(await db.from("conversations").select(CONV_COLS).eq("workspace_id", ws)
    .gte("last_inbound_at", "1970-01-01").order("last_inbound_at", { ascending: false }).limit(500)) as Conversation[];
  const waiting = new Set(convs.filter((c) => c.status === "needs_human" && c.opportunity_id).map((c) => c.opportunity_id));
  // Resposta de e-mail a um contato iniciado por nós: entra na fila mesmo sem a oportunidade ser "de entrada".
  const listed = new Set(opps.map((o) => o.id));
  const replied = [...waiting].filter((id): id is string => !!id && !listed.has(id));
  const answeredByMail = new Map<string, string>();
  if (replied.length) {
    opps.push(...must(await db.from("opportunities").select(OPP_COLS).eq("workspace_id", ws).in("id", replied)) as Opp[]);
    for (const c of convs) if (c.opportunity_id && !listed.has(c.opportunity_id)) answeredByMail.set(c.opportunity_id, iso(c.last_inbound_at!));
  }
  const byOpp = new Map(quals.map((q) => [q.opportunity_id, q]));
  const rows: InboxRow[] = [];
  const row = (r: Omit<InboxRow, "sla">) => rows.push({ ...r, sla: slaState(r.since, r.respondedAt, timezone, now, calendar) });

  for (const o of opps) {
    const mailed = answeredByMail.get(o.id);
    const since = mailed ?? inboundSince({ ...o, inbound_at: o.inbound_at && iso(o.inbound_at), created_at: iso(o.created_at) });
    if (!since) continue;
    const q = byOpp.get(o.id);
    row({ type: "opportunity", id: o.id, title: o.title, channel: mailed ? "E-mail" : channelOf(o), since,
      respondedAt: !mailed && o.first_response_at ? iso(o.first_response_at) : null, needsHuman: !!q?.needs_human || waiting.has(o.id),
      reason: q?.handoff_reason ?? null, missing: q ? q.missing.map(fieldLabel) : null, closed: !open.has(o.stage_id) });
  }

  const orphans = convs.filter((c) => !c.opportunity_id);
  if (orphans.length) {
    type Row = { conversation_id: string; direction: string; status: string; idempotency_key: string | null; created_at: string };
    const messages: Row[] = [];
    for (const ids of chunks(orphans.map((c) => c.id), 100)) {
      messages.push(...await fetchAll<Row>((a, b) => db.from("messages").select("conversation_id,direction,status,idempotency_key,created_at")
        .eq("workspace_id", ws).in("conversation_id", ids).order("created_at").range(a, b)));
    }
    const contacts: { id: string; name: string }[] = [];
    for (const ids of chunks(orphans.flatMap((c) => (c.contact_id ? [c.contact_id] : [])), 100)) {
      contacts.push(...must(await db.from("contacts").select("id,name").eq("workspace_id", ws).in("id", ids)) as typeof contacts);
    }
    const names = new Map(contacts.map((c) => [c.id, c.name]));
    for (const c of orphans) {
      const own = messages.filter((m) => m.conversation_id === c.id);
      const first = own.find((m) => m.direction === "in");
      const reply = first && own.find((m) => Date.parse(m.created_at) >= Date.parse(first.created_at)
        && (m.direction === "manual_log" || (m.direction === "out" && m.idempotency_key?.startsWith("manual:") && ["accepted", "sent", "delivered", "read"].includes(m.status))));
      const web = c.phone.startsWith("web:");
      row({ type: "conversation", id: c.id, title: names.get(c.contact_id ?? "") ?? (web ? "Visitante do site" : c.phone),
        channel: web ? "Webchat" : c.referral ? "Anúncio (WhatsApp)" : "WhatsApp", since: iso(first?.created_at ?? c.last_inbound_at!),
        respondedAt: reply ? iso(reply.created_at) : null, needsHuman: c.status === "needs_human", reason: null, missing: null, closed: c.status === "closed" });
    }
  }

  const requests = must(await db.from("quote_requests").select("id,name,company_name,created_at").eq("workspace_id", ws)
    .is("opportunity_id", null).order("created_at", { ascending: false }).limit(100)) as
    { id: string; name: string; company_name: string | null; created_at: string }[];
  for (const r of requests) {
    row({ type: "request", id: r.id, title: r.company_name ? `${r.name} (${r.company_name})` : r.name, channel: "Site",
      since: iso(r.created_at), respondedAt: null, needsHuman: false, reason: null, missing: null, closed: false });
  }
  return rows.sort((a, b) => b.since.localeCompare(a.since));
}

/** Liga ao CRM uma conversa de WhatsApp que chegou sem oportunidade, preservando a hora da entrada. */
export async function openFromConversation(db: SupabaseClient, ws: string, conversationId: string): Promise<string> {
  const conv = must(await db.from("conversations").select(CONV_COLS).eq("workspace_id", ws).eq("id", conversationId).maybeSingle()) as Conversation | null;
  if (!conv) throw new Error("Conversa não encontrada.");
  if (conv.opportunity_id) return conv.opportunity_id;
  const web = conv.phone.startsWith("web:");
  const contact = conv.contact_id
    ? (must(await db.from("contacts").select("name,company_id").eq("workspace_id", ws).eq("id", conv.contact_id).maybeSingle()) as
        { name: string; company_id: string | null } | null)
    : null;
  const first = must(await db.from("messages").select("created_at").eq("workspace_id", ws).eq("conversation_id", conv.id)
    .eq("direction", "in").order("created_at").limit(1)) as { created_at: string }[];
  const created = await createOpportunity(db, ws, {
    title: web ? `Webchat: ${contact?.name ?? "visitante do site"}` : `WhatsApp: ${contact?.name ?? conv.phone}`, signal: "confirmed_interest",
    signalReason: web ? "Contato recebido pelo chat do site" : "Contato recebido pelo WhatsApp",
    contactId: conv.contact_id, companyId: contact?.company_id ?? null, origin: { channel: web ? "site" : conv.referral ? "meta_ads" : "whatsapp" },
    dedupeKey: web ? `web:${conv.id}` : `wa:${conv.id}`, inbound: true,
  });
  if (created.blocked) throw new Error("Não foi possível abrir a oportunidade.");
  const since = first[0] ? iso(first[0].created_at) : conv.last_inbound_at ? iso(conv.last_inbound_at) : null;
  if (created.created && since) {
    must(await db.from("opportunities").update({ inbound_at: since }).eq("workspace_id", ws).eq("id", created.id));
  }
  must(await db.from("conversations").update({ opportunity_id: created.id }).eq("workspace_id", ws).eq("id", conv.id));
  if (since) await backfillResponse(db, ws, created.id, [conv.id], since);
  return created.id;
}

/** Pedido do site cujo vínculo com o CRM falhou. */
export async function openFromRequest(db: SupabaseClient, ws: string, requestId: string): Promise<string> {
  const r = must(await db.from("quote_requests").select("id,name,company_name,phone,document,opportunity_id,origin,needed_by,created_at")
    .eq("workspace_id", ws).eq("id", requestId).maybeSingle()) as
    { id: string; name: string; company_name: string | null; phone: string; document: string | null; opportunity_id: string | null; origin: { channel?: string }; needed_by: unknown; created_at: string } | null;
  if (!r) throw new Error("Pedido não encontrado.");
  if (r.opportunity_id) return r.opportunity_id;
  // Mesmo vínculo do envio pelo site; permissão de WhatsApp não é concedida aqui.
  const company = r.company_name || r.document ? await upsertCompany(db, ws, { name: r.company_name || r.name, document: r.document }) : null;
  const contact = await upsertContact(db, ws, { name: r.name, phone: r.phone, companyId: company?.id ?? null, source: "site" });
  const created = await createOpportunity(db, ws, {
    companyId: company?.id ?? null, contactId: contact.id,
    title: `Cotação: brindes (${r.company_name || r.name})`, signal: "quote_received", signalReason: "Pedido de cotação enviado pelo site",
    signalQuality: "high", origin: { ...r.origin, channel: r.origin?.channel ?? "site" } as never, desiredDelivery: day(r.needed_by),
    dedupeKey: `quote:${r.id}`, inbound: true,
  });
  if (created.blocked) throw new Error("Não foi possível abrir a oportunidade.");
  must(await db.from("opportunities").update({ inbound_at: iso(r.created_at) }).eq("workspace_id", ws).eq("id", created.id));
  must(await db.from("quote_requests").update({ opportunity_id: created.id }).eq("workspace_id", ws).eq("id", r.id));
  must(await db.from("attachments").update({ opportunity_id: created.id }).eq("workspace_id", ws).eq("quote_request_id", r.id));
  return created.id;
}

/** Id derivado da oportunidade: duas execuções simultâneas colidem na chave primária em vez de duplicar. */
export function draftQuoteId(ws: string, opportunityId: string) {
  const h = createHash("sha256").update(`attendance-quote:${ws}:${opportunityId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Rascunho calculado no servidor a partir do catálogo: preço só de faixa cadastrada (senão 0),
 * sempre pendente de revisão. Não publica nem envia nada.
 */
export async function createQuoteDraft(db: SupabaseClient, ws: string, o: {
  opportunityId: string; billedBy: string; productIds: string[]; timezone: string; rules: Record<string, number>;
}): Promise<{ quoteId: string; created: boolean; warnings?: string[] }> {
  const opp = must(await db.from("opportunities").select("id,company_id").eq("workspace_id", ws).eq("id", o.opportunityId).maybeSingle()) as
    { id: string; company_id: string | null } | null;
  if (!opp) throw new Error("Oportunidade não encontrada.");
  if (opp.company_id && await isProtected(db, ws, opp.company_id)) throw new Error("Carteira protegida: cotação bloqueada até a gestão liberar.");
  const derived = draftQuoteId(ws, opp.id);
  const existing = must(await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", opp.id).limit(1)) as { id: string }[];
  // Um rascunho próprio interrompido antes da versão é completado; qualquer outro orçamento é reaproveitado.
  if (existing[0] && existing[0].id !== derived) return { quoteId: existing[0].id, created: false };
  if (existing[0]) {
    const versions = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", derived).limit(1)) as { id: string }[];
    if (versions.length) return { quoteId: derived, created: false };
  } else if (!o.billedBy.trim()) throw new Error("Informe quem fatura.");

  const saved = await loadSaved(db, ws, opp.id);
  const fields = saved?.data.fields ?? {};
  const all = await loadCommercialCatalog(db, ws);
  const wanted = fields.product?.value.trim().toLowerCase();
  const chosen = o.productIds.length ? all.filter((p) => o.productIds.includes(p.id))
    : all.filter((p) => p.name.trim().toLowerCase() === wanted).slice(0, 1);
  const asked = Number(fields.quantity?.value) || null;
  const quantity = asked ?? 1;
  const start = today(o.timezone);
  let option: Option | null = null;
  if (chosen.length === 1 && asked) {
    const built = productOption(chosen[0], { quantity, today: start, neededBy: fields.needed_by?.value ?? null, rules: o.rules, extras: NO_EXTRAS }, "");
    if (isOption(built)) option = built;
  }
  const lines = chosen.map((p) => ({
    description: p.name, product_id: p.id, variant: "", engraving: "", quantity,
    unit_price_cents: (asked && p.available && asked >= p.min_quantity ? tierPrice(tiersOf(p.commercial?.price_tiers), asked) : null) ?? 0,
  }));
  // Produto fora do catálogo entra só pelo texto, sem preço.
  const items = option?.items ?? (lines.length || !fields.product ? lines
    : [{ description: fields.product.value, variant: "", engraving: "", quantity, unit_price_cents: 0 }]);

  if (!existing[0]) {
    const quote = await db.from("quotes").insert({ id: derived, workspace_id: ws, opportunity_id: opp.id, billed_by: o.billedBy.trim().slice(0, 160) });
    // Outra execução criou no mesmo instante: ela grava a versão.
    if (quote.error?.code === "23505") return { quoteId: derived, created: false };
    if (quote.error) throw new Error(quote.error.message);
  }
  const version = await db.from("quote_versions").insert({
    workspace_id: ws, quote_id: derived, version: 1, items, total_cents: items.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0),
    valid_until: addDays(start, o.rules.quote_days ?? 2),
    delivery_estimate: option?.deliveryEstimate ?? addDays(start, forecastDays(o.rules)),
    // Frete e custos extras não informados: uma pessoa revisa antes de publicar.
    needs_margin_approval: true,
  }).select("id").single();
  if (version.error?.code === "23505") return { quoteId: derived, created: false };
  if (version.error) throw new Error(version.error.message);
  if (option) {
    must(await writeCosts(db, {
      quote_version_id: version.data.id, workspace_id: ws, ...option.costs, margin_bps: option.marginBps,
      min_margin_bps: option.minMarginBps, needed_by: fields.needed_by?.value ?? null, lead_days: option.leadDays,
      pending_costs: option.pending, fee_cents: option.feeCents, floor_bps: option.minMarginBps,
      ...(option.costSources.length ? { cost_sources: option.costSources } : {}),
      // A quantidade veio da conversa, não de digitação na cotação.
      value_origins: { ...option.origins, items: option.origins.items.map((i) => ({ ...i, from: { ...i.from, quantity: "atendimento" } })) },
    }));
  }
  // O rascunho sai com o preço de faixa, mas a falta de estoque informado fica registrada e devolvida.
  const warnings = stockWarnings(items, all);
  if (warnings.length) {
    must(await db.from("activities").insert({ workspace_id: ws, opportunity_id: opp.id, kind: "attendance",
      body: `Atenção no rascunho de cotação: ${warnings.join("; ")}.` }));
  }
  return { quoteId: derived, created: true, warnings };
}
