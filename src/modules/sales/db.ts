import { fail } from "@/lib/flash";

type Result = { data: unknown; error: { message: string; code?: string } | null };

/** Para mutações com .select(): erro ou zero linhas (RLS) viram aviso na tela. */
export async function must(query: PromiseLike<Result>, back: string) {
  const { data, error } = await query;
  if (error) fail(back, error.code === "23505" ? "Já existe um registro com esses dados." : error.message);
  if (Array.isArray(data) && !data.length) fail(back, "Nada foi alterado: registro inexistente ou sem permissão.");
  return data as { id: string }[];
}
export const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
export const likeTerm = (q: string) => `%${q.replace(/[\\%_,()]/g, " ").trim()}%`;
export const PAGE_SIZE = 25;
export const pageOf = (p?: string) => Math.max(1, Number(p) || 1);
