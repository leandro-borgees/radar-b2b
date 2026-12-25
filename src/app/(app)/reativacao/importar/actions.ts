"use server";
import { requireContext } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { done, fail } from "@/lib/flash";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { sweepNotice } from "@/modules/crm/protection";
import { MAX_BYTES, MAX_ROWS, readSpreadsheet } from "@/modules/reactivation/csv";
import { importRows } from "@/modules/reactivation/import";
import { autoMapping, FIELDS, KINDS, validateRows, type Kind, type Mapping } from "@/modules/reactivation/mapping";

const ROLES: Role[] = ["owner", "commercial_manager"];
const HOME = "/reativacao/importar";
type Stored = { columns: Mapping; header: string[]; rows: string[][]; partnerId?: string | null };

export async function uploadFile(form: FormData) {
  const { supabase, workspace } = await requireContext(ROLES);
  const kind = String(form.get("kind")) as Kind, file = form.get("file");
  const back = kind === "protected" ? "/configuracoes/carteira" : HOME;
  if (!KINDS.includes(kind) || !(file instanceof File) || !file.size) fail(back, "Escolha o tipo e o arquivo.");
  const f = file as File;
  if (f.size > MAX_BYTES) fail(back, "Arquivo acima de 4 MB. Divida em partes.");
  const bytes = new Uint8Array(await f.arrayBuffer());
  let table: string[][] = [], problem = "";
  try { table = await readSpreadsheet(f.name, bytes); } catch (e) { problem = (e as Error).message; }
  if (problem) fail(back, problem);
  if (table.length < 2) fail(back, "O arquivo precisa de cabeçalho e ao menos uma linha.");
  const [header, ...rows] = table;
  if (rows.length > MAX_ROWS) fail(back, `Máximo de ${MAX_ROWS} linhas por arquivo.`);
  const partnerId = kind === "protected" ? String(form.get("partner_id") ?? "") || null : null;
  const hash = sha256(Buffer.from(bytes).toString("base64"));
  const { data: existing } = await supabase.from("import_batches").select("id,status")
    .eq("workspace_id", workspace.id).eq("kind", kind).eq("file_hash", hash).maybeSingle();
  if (existing?.status === "done") {
    // Se a revisão do funil foi interrompida, reenviar o arquivo da carteira a refaz.
    const notice = kind === "protected" ? await sweepNotice(supabase, adminClient, workspace.id) : "";
    done(`${HOME}/${existing.id}`, `Este arquivo já foi importado.${notice}`);
  }
  if (existing?.status === "preview") {
    if (kind === "protected") {
      // O parceiro escolhido agora vale sobre o do envio anterior.
      const { error } = await supabase.from("import_batches")
        .update({ mapping: { columns: autoMapping(kind, header), header, rows, partnerId } })
        .eq("workspace_id", workspace.id).eq("id", existing.id);
      if (error) fail(back, error.message);
    }
    done(`${HOME}/${existing.id}`, "Prévia retomada.");
  }
  // As linhas ficam em mapping até a confirmação; são apagadas depois.
  const { data, error } = await supabase.from("import_batches").upsert({
    workspace_id: workspace.id, kind, file_name: f.name.slice(0, 200), file_hash: hash, status: "preview",
    total_rows: rows.length, ok_rows: 0, errors: [], mapping: { columns: autoMapping(kind, header), header, rows, partnerId },
  }, { onConflict: "workspace_id,kind,file_hash" }).select("id").single();
  if (error) fail(HOME, error.message);
  done(`${HOME}/${data!.id}`, "Confira o mapeamento antes de importar.");
}

async function loadBatch(form: FormData) {
  const ctx = await requireContext(ROLES);
  const id = String(form.get("batch"));
  const { data } = await ctx.supabase.from("import_batches").select("id,kind,status,mapping")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (!data || data.status !== "preview" || !(data.mapping as Stored).rows) fail(HOME, "Prévia não encontrada ou já processada.");
  return { ...ctx, batch: data!, stored: data!.mapping as Stored };
}

export async function saveMapping(form: FormData) {
  const { supabase, workspace, batch, stored } = await loadBatch(form);
  const columns: Mapping = {};
  for (const f of FIELDS[batch.kind as Kind]) {
    const v = String(form.get(`col_${f.key}`) ?? "");
    if (/^\d+$/.test(v) && Number(v) < stored.header.length) columns[f.key] = Number(v);
  }
  const { error } = await supabase.from("import_batches").update({ mapping: { ...stored, columns } })
    .eq("workspace_id", workspace.id).eq("id", batch.id);
  if (error) fail(`${HOME}/${batch.id}`, error.message);
  done(`${HOME}/${batch.id}`, "Mapeamento atualizado.");
}

export async function confirmImport(form: FormData) {
  const { supabase, workspace, batch, stored } = await loadBatch(form);
  const kind = batch.kind as Kind;
  const checked = validateRows(kind, stored.rows, stored.columns);
  if (!checked.rows.length) fail(`${HOME}/${batch.id}`, "Nenhuma linha válida para importar.");
  const result = await importRows(supabase, workspace.id, batch.id, kind, checked.rows, stored.partnerId ?? null);
  const errors = [...checked.errors, ...result.errors].sort((a, b) => a.line - b.line);
  // Falha de gravação mantém "failed": reenviar o mesmo arquivo reprocessa sem duplicar.
  const status = result.errors.length ? "failed" : "done";
  const { error } = await supabase.from("import_batches")
    .update({ status, ok_rows: result.ok, errors, mapping: { columns: stored.columns, partnerId: stored.partnerId } })
    .eq("workspace_id", workspace.id).eq("id", batch.id);
  if (error) fail(HOME, error.message);
  let notice = "";
  if (kind === "protected") {
    if (errors.length) notice += ` ATENÇÃO: as ${errors.length} linhas com erro NÃO estão protegidas.`;
    notice += await sweepNotice(supabase, adminClient, workspace.id);
  }
  done(`${HOME}/${batch.id}`, `${result.ok} linhas importadas, ${result.duplicates} já existiam, ${errors.length} com erro.${notice}`);
}
