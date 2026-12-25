/**
 * Arquivos do envio direto que nunca viraram anexo ou arte. Conservador: todas as leituras
 * acontecem antes da única remoção, e qualquer erro interrompe sem apagar nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUploadPath, isUuid } from "@/modules/sales/direct-upload";

const FOLDERS = ["quote-requests", "art", "opportunities", "mockup"] as const;
/** Toda tabela que guarda caminho do bucket private-files precisa estar aqui. */
const REFERENCES = ["attachments", "art_versions", "creative_assets"] as const;
export const MIN_AGE_MS = 24 * 3_600_000;
export const MAX_REMOVALS = 50;
/** Teto de subpastas examinadas por pasta e execução; a ordem é sorteada para cobrir todas com o tempo. */
export const MAX_OWNERS = 50;
const PAGE = 100;
const CHUNK = 50;

type Entry = { name: string; id: string | null; created_at?: string | null; updated_at?: string | null };

async function listAll(db: SupabaseClient, prefix: string) {
  const out: Entry[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db.storage.from("private-files")
      .list(prefix, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error || !data) throw new Error(`Falha ao listar arquivos: ${error?.message ?? "sem resposta"}`);
    out.push(...(data as Entry[]));
    if (data.length < PAGE) return out;
  }
}

function shuffle<T>(list: T[], random: () => number) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/** Sem filtro de workspace de propósito: qualquer linha que aponte para o arquivo o protege. */
async function unreferenced(db: SupabaseClient, paths: string[]) {
  const used = new Set<string>();
  for (const table of REFERENCES) {
    for (let i = 0; i < paths.length; i += CHUNK) {
      const { data, error, count } = await db.from(table).select("storage_path", { count: "exact" })
        .in("storage_path", paths.slice(i, i + CHUNK));
      // Resposta cortada pelo limite de linhas esconderia uma referência.
      if (error || !data || count === null || count !== data.length) {
        throw new Error(`Falha ao conferir ${table}: ${error?.message ?? "resposta incompleta"}`);
      }
      for (const row of data) used.add(row.storage_path as string);
    }
  }
  return paths.filter((p) => !used.has(p));
}

const isOld = (file: Entry, now: number) => {
  const created = Date.parse(file.created_at ?? "");
  const updated = file.updated_at ? Date.parse(file.updated_at) : created;
  // Data ausente ou inválida vira NaN e a comparação falha: o arquivo fica.
  return now - Math.max(created, updated) > MIN_AGE_MS;
};

/** Devolve os caminhos apagados. */
export async function removeOrphans(db: SupabaseClient, workspaceId: string,
  { now = Date.now(), random = Math.random } = {}) {
  if (!isUuid(workspaceId)) throw new Error("Operação inválida.");
  const candidates: string[] = [];
  for (const folder of FOLDERS) {
    const base = `${workspaceId}/${folder}`;
    const owners = (await listAll(db, base)).filter((e) => e.id === null && isUuid(e.name));
    for (const owner of shuffle(owners, random).slice(0, MAX_OWNERS)) {
      for (const file of await listAll(db, `${base}/${owner.name}`)) {
        const path = `${base}/${owner.name}/${file.name}`;
        if (file.id !== null && isUploadPath(path, workspaceId, folder) && isOld(file, now)) candidates.push(path);
      }
    }
  }
  const batch = (await unreferenced(db, candidates)).slice(0, MAX_REMOVALS);
  // Segunda conferência logo antes de apagar: um formulário pode ter sido enviado durante a varredura.
  const orphans = batch.length ? await unreferenced(db, batch) : [];
  if (!orphans.length) return orphans;
  const { error } = await db.storage.from("private-files").remove(orphans);
  if (error) throw new Error(`Falha ao apagar arquivos soltos: ${error.message}`);
  return orphans;
}
