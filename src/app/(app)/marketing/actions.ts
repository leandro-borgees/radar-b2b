"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { toCents } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { recordTouchpoint, syncTouchpoints } from "@/modules/marketing/attribution";
import { channelDef, statusProblem, STATUS_LABEL, type ChannelStatus } from "@/modules/marketing/channels";

const PAGE = "/marketing/canais";
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveChannel(f: FormData) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "media"]);
  const def = channelDef(field(f, "channel"));
  const status = field(f, "status") as ChannelStatus;
  if (!def || !Object.hasOwn(STATUS_LABEL, status)) fail(PAGE, "Canal ou estado inválido.");
  let connected = false;
  if (def!.provider) {
    const { data, error } = await supabase.from("connections").select("id").eq("workspace_id", workspace.id)
      .eq("provider", def!.provider).eq("status", "connected").limit(1);
    if (error) fail(PAGE, error.message);
    connected = Boolean(data?.length);
  }
  const problem = statusProblem(def!, status, connected, role === "owner");
  if (problem) fail(PAGE, `${def!.label}: ${problem}`);
  const rawCost = field(f, "cost");
  const cost = rawCost ? toCents(rawCost) : 0;
  if (cost === null || cost < 0) fail(PAGE, "Custo inválido.");
  const link = field(f, "link");
  if (link && !/^https?:\/\//i.test(link)) fail(PAGE, "O link precisa começar com http:// ou https://.");
  const { error } = await supabase.from("channel_configs").upsert({
    workspace_id: workspace.id, channel: def!.key, status, monthly_cost_cents: cost,
    entry_method: field(f, "method").slice(0, 300) || null, link_url: link || null, notes: field(f, "notes").slice(0, 1000) || null,
  }, { onConflict: "workspace_id,channel" });
  if (error) fail(PAGE, error.message);
  done(PAGE, `${def!.label} salvo.`);
}

export async function addInteraction(f: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner", "commercial_manager"]);
  const def = channelDef(field(f, "channel"));
  const opportunityId = field(f, "opportunity");
  if (!def || !opportunityId) fail(PAGE, "Escolha a oportunidade e o canal.");
  // A leitura pelo cliente do usuário garante o acesso antes da gravação do servidor.
  const { data } = await supabase.from("opportunities").select("id").eq("workspace_id", workspace.id).eq("id", opportunityId).maybeSingle();
  if (!data) fail(PAGE, "Oportunidade não encontrada.");
  let problem = "";
  try {
    await recordTouchpoint(adminClient(), workspace.id, {
      opportunityId, channel: def!.key, kind: "manual", origin: { note: field(f, "note").slice(0, 300), by: user.id },
      dedupeKey: `manual:${opportunityId}:${def!.key}:${new Date().toISOString().slice(0, 16)}`,
    });
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, "Interação registrada. A primeira origem não muda.");
}

export async function syncAttribution() {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  let added = 0, problem = "";
  try {
    added = await syncTouchpoints(adminClient(), workspace.id);
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, `${added} interação(ões) registrada(s).`);
}
