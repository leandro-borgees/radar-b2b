"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { aiDeps } from "@/modules/ai/service";
import { collectFromPage, collectFromSearch, reviewCandidate, summarize, type Collected, type Competitor } from "@/modules/intel/competitor-watch";
import { searchDeps } from "@/modules/intel/research-deps";
import { anthropicWebSearch } from "@/modules/intel/web-search";

const BACK = "/concorrencia/coleta";
const message = (e: unknown) => (e instanceof Error ? e.message : "Falha inesperada.");

async function competitor(ws: string, raw: unknown) {
  const id = z.uuid().safeParse(raw).data;
  const found = id ? await adminClient().from("competitors").select("id,name,site_url").eq("workspace_id", ws).eq("id", id).eq("active", true).maybeSingle() : null;
  return (found?.data as Competitor | null) ?? null;
}

async function report(run: () => Promise<Collected>) {
  let r: Collected;
  try { r = await run(); } catch (e) { console.error(e); r = { error: message(e) }; }
  if ("error" in r) return fail(BACK, r.error);
  revalidatePath(BACK);
  done(BACK, `${r.added} item(ns) para revisão, ${r.duplicates} já conhecido(s). ${r.notice ?? ""}`.trim());
}

export async function collectPage(form: FormData) {
  const { workspace } = await requireContext(COMMERCIAL);
  const c = await competitor(workspace.id, form.get("competitor_id"));
  if (!c) fail(BACK, "Escolha um concorrente ativo.");
  const url = String(form.get("url") ?? "").trim() || c!.site_url || "";
  await report(() => collectFromPage(adminClient(), workspace.id, c!, url, { ai: aiDeps(workspace.id, { tier: "standard" }) }));
}

export async function collectWeb(form: FormData) {
  const { workspace, user } = await requireContext(COMMERCIAL);
  const c = await competitor(workspace.id, form.get("competitor_id"));
  if (!c) fail(BACK, "Escolha um concorrente ativo.");
  await report(() => collectFromSearch(adminClient(), workspace.id, c!,
    anthropicWebSearch(searchDeps(workspace.id, { agent: "competitor" })), { userId: user.id }));
}

export async function review(form: FormData) {
  const { workspace } = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data, approve = form.get("decision") === "approve";
  if (!id) fail(BACK, "Item inválido.");
  let problem = "";
  try { await reviewCandidate(adminClient(), workspace.id, id!, approve); } catch (e) { problem = message(e); }
  if (problem) fail(BACK, problem);
  revalidatePath(BACK);
  done(BACK, approve ? "Observação registrada." : "Item recusado.");
}

export async function makeSummary() {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  let problem = "";
  try { await summarize(adminClient(), workspace.id, aiDeps(workspace.id, { tier: "standard" }), today(workspace.timezone)); }
  catch (e) { console.error(e); problem = message(e); }
  if (problem) fail(BACK, problem);
  revalidatePath(BACK);
  done(BACK, "Resumo atualizado.");
}
