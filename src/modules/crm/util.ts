/** Regras puras do CRM (sem banco), cobertas por tests/crm*.test.ts. */
export const PAGE_SIZE = 20;
export const LOSS_REASONS = ["Preço", "Prazo não atende", "Sem retorno do cliente", "Comprou de outro fornecedor",
  "Evento cancelado ou adiado", "Fora do nosso escopo", "Carteira protegida"] as const;
export const PERMISSION_LABEL = {
  unknown: "Não informada", transactional: "Somente atendimento", marketing: "Marketing autorizado", opted_out: "Descadastrado",
} as const;
export type Permission = keyof typeof PERMISSION_LABEL;
export const CHANNELS = ["google_ads", "instagram_ads", "meta_ads", "site", "whatsapp", "email", "phone", "linkedin", "visit",
  "event", "referral", "repurchase", "partnership", "tender", "marketplace", "import", "manual", "unknown"] as const;
export const CHANNEL_LABEL: Record<(typeof CHANNELS)[number], string> = {
  google_ads: "Google Ads", instagram_ads: "Instagram Ads", meta_ads: "Meta Ads", site: "Site", whatsapp: "WhatsApp",
  email: "E-mail", phone: "Ligação", linkedin: "LinkedIn", visit: "Visita", event: "Evento", referral: "Indicação",
  repurchase: "Recompra", partnership: "Parceria", tender: "Compra pública", marketplace: "Diretório/marketplace",
  import: "Importação", manual: "Cadastro manual", unknown: "Desconhecida",
};
/** moveStage localiza a etapa de qualificação por este nome. */
export const LOCKED_STAGE = "Qualificada";

export const pageNumber = (p: unknown) => Math.min(10_000, Math.max(1, Math.floor(Number(p)) || 1));

/** Remove o que quebraria um filtro .or() do PostgREST e escapa curingas do LIKE. */
export function searchTerm(q: unknown): string {
  if (typeof q !== "string") return "";
  return q.replace(/[,()"*:\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80).replace(/[%_]/g, "\\$&");
}
export const orIlike = (columns: string[], term: string) => columns.map((c) => `${c}.ilike.%${term}%`).join(",");

/** Célula CSV entre aspas, neutralizando fórmulas de planilha. */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : Array.isArray(value) ? value.join(" | ") : String(value);
  if (/^[\t\r\n]|^\s*[=+\-@＝＋－＠]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
export const toCsv = (head: string[], rows: unknown[][]) =>
  "\uFEFF" + [head, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n");

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Identifica o arquivo pelos primeiros bytes; o tipo declarado pelo navegador é ignorado. */
export function detectFile(b: Uint8Array): { mime: string; ext: string } | null {
  const at = (offset: number, sig: number[]) => sig.every((v, i) => b[offset + i] === v);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", ext: "png" };
  if (at(0, [0xff, 0xd8, 0xff])) return { mime: "image/jpeg", ext: "jpg" };
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return { mime: "image/webp", ext: "webp" };
  if (at(0, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: "application/pdf", ext: "pdf" };
  return null;
}
export function safeFileName(name: string, ext: string) {
  const base = name.replace(/\.[^.]*$/, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "arquivo"}.${ext}`;
}

function offsetMs(instant: number, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(instant / 1000) * 1000;
}
/** "AAAA-MM-DDTHH:mm" no fuso da operação -> ISO UTC. */
export function zonedToIso(local: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const wall = Date.parse(local + ":00Z");
  if (Number.isNaN(wall)) return null;
  const first = wall - offsetMs(wall, timeZone);
  return new Date(wall - offsetMs(first, timeZone)).toISOString();
}
export const isoToZoned = (iso: string, timeZone: string) =>
  new Date(Date.parse(iso) + offsetMs(Date.parse(iso), timeZone)).toISOString().slice(0, 16);

const LEAD_KEYS = ["quote_days", "art_days", "supply_days", "personalization_days", "shipping_days", "buffer_days"] as const;
/** Estimativa em dias corridos a partir das regras comerciais. É apoio, não decisão. */
export function viability(desired: string | null, todayIso: string, rules: Record<string, number>) {
  const needed = LEAD_KEYS.reduce((sum, k) => sum + (Number(rules[k]) || 0), 0);
  if (!desired) return { needed, available: null, ok: null };
  const available = Math.round((Date.parse(desired) - Date.parse(todayIso)) / 86_400_000);
  return { needed, available, ok: available >= needed };
}

export const waLink = (phone: string, text: string) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;

export function inviteState(i: { accepted_at: string | null; revoked_at: string | null; expires_at: string }, now = new Date()) {
  if (i.revoked_at) return "revoked" as const;
  if (i.accepted_at) return "accepted" as const;
  return new Date(i.expires_at) <= now ? ("expired" as const) : ("pending" as const);
}

/** Motivo para recusar a alteração das etapas; null se o funil continua válido. */
export function stagesProblem(next: { kind: string }[]): string | null {
  if (next[0]?.kind !== "open") return "A primeira etapa precisa ser do tipo em andamento.";
  for (const [kind, label] of [["won", "ganho"], ["lost", "perda"]]) {
    if (!next.some((s) => s.kind === kind)) return `O funil precisa de ao menos uma etapa de ${label}.`;
  }
  return null;
}
