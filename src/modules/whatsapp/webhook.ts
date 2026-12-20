import { createHmac, timingSafeEqual } from "node:crypto";

/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(corpo bruto, app secret). */
export function verifySignature(raw: Buffer | string, header: string | null, secret: string): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const hex = header.slice(7);
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(raw).digest(), Buffer.from(hex, "hex"));
}

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type Referral = {
  source_url?: string; source_id?: string; source_type?: string; headline?: string; body?: string;
  media_type?: string; image_url?: string; video_url?: string; thumbnail_url?: string; ctwa_clid?: string;
};
export type Media = { kind: string; id: string; mime?: string; filename?: string; caption?: string };
export type InboundMessage = {
  type: "message"; phoneNumberId: string; id: string; from: string; name: string | null;
  at: string; text: string | null; media: Media | null; referral: Referral | null;
};
export type StatusEvent = {
  type: "status"; phoneNumberId: string; id: string; status: string; at: string; detail: string | null;
};
export type PreferenceEvent = {
  type: "preference"; phoneNumberId: string; from: string; value: "stop" | "resume"; at: string;
};
export type WebhookItem = InboundMessage | StatusEvent | PreferenceEvent;

/* eslint-disable @typescript-eslint/no-explicit-any -- payload externo, validado campo a campo */
const str = (v: any): string | null => (typeof v === "string" && v ? v : null);
const list = (v: any): any[] => (Array.isArray(v) ? v : []);
const iso = (v: any) => {
  const n = Number(v);
  return new Date(Number.isFinite(n) && n > 0 ? n * 1000 : Date.now()).toISOString();
};
/** Sem telefone (usuário com nome de usuário) guardamos o BSUID, identificado. */
const sender = (phone: any, bsuid: any) => str(phone) ?? (str(bsuid) ? `bsuid:${bsuid}` : null);
const REFERRAL_KEYS = ["source_url", "source_id", "source_type", "headline", "body", "media_type", "image_url", "video_url", "thumbnail_url", "ctwa_clid"] as const;
const MEDIA_TYPES = ["image", "audio", "video", "document", "sticker"];

function referral(r: any): Referral | null {
  if (!r || typeof r !== "object") return null;
  const out: Referral = {};
  for (const k of REFERRAL_KEYS) if (str(r[k])) out[k] = r[k];
  return Object.keys(out).length ? out : null;
}

export function parseWebhook(payload: any): WebhookItem[] {
  const items: WebhookItem[] = [];
  if (payload?.object !== "whatsapp_business_account") return items;
  for (const entry of list(payload.entry)) for (const change of list(entry?.changes)) {
    const value = change?.value;
    const phoneNumberId = str(value?.metadata?.phone_number_id);
    if (!phoneNumberId) continue;
    if (change.field === "user_preferences") {
      for (const p of list(value.user_preferences)) {
        const from = sender(p?.wa_id, p?.user_id);
        if (from && p.category === "marketing_messages" && (p.value === "stop" || p.value === "resume")) {
          items.push({ type: "preference", phoneNumberId, from, value: p.value, at: iso(p.timestamp) });
        }
      }
      continue;
    }
    if (change.field !== "messages") continue;
    for (const m of list(value.messages)) {
      const id = str(m?.id), from = sender(m?.from, m?.from_user_id);
      if (!id || !from) continue;
      const contact = list(value.contacts).find((c) => (m.from && c?.wa_id === m.from) || (m.from_user_id && c?.user_id === m.from_user_id));
      const media = MEDIA_TYPES.includes(m.type) && str(m[m.type]?.id)
        ? {
            kind: m.type as string, id: m[m.type].id as string, mime: str(m[m.type].mime_type) ?? undefined,
            filename: str(m[m.type].filename) ?? undefined, caption: str(m[m.type].caption) ?? undefined,
          }
        : null;
      const text = str(m.text?.body) ?? str(m.button?.text) ?? str(m.interactive?.button_reply?.title)
        ?? str(m.interactive?.list_reply?.title) ?? media?.caption ?? (media ? null : `[${str(m.type) ?? "mensagem"} não exibida]`);
      items.push({ type: "message", phoneNumberId, id, from, name: str(contact?.profile?.name), at: iso(m.timestamp), text, media, referral: referral(m.referral) });
    }
    for (const s of list(value.statuses)) {
      const id = str(s?.id), status = str(s?.status);
      if (!id || !status) continue;
      const e = list(s.errors)[0];
      items.push({
        type: "status", phoneNumberId, id, status, at: iso(s.timestamp),
        detail: e ? `${e.code ?? ""} ${e.error_data?.details ?? e.title ?? ""}`.trim() : null,
      });
    }
  }
  return items;
}

export const itemKey = (i: WebhookItem) =>
  i.type === "message" ? `msg:${i.id}` : i.type === "status" ? `st:${i.id}:${i.status}` : `pref:${i.from}:${i.value}:${i.at}`;

const RANK: Record<string, number> = { queued: 0, recorded: 0, accepted: 1, sent: 2, delivered: 3, read: 4 };
/** Próximo status; null se o evento chega atrasado. "played" (áudio ouvido) conta como lido. */
export function nextStatus(current: string, incoming: string): string | null {
  const s = incoming === "played" ? "read" : incoming;
  if (s === "failed") return ["delivered", "read", "failed"].includes(current) ? null : "failed";
  if (!(s in RANK) || RANK[s] < 2) return null;
  if (current === "failed") return RANK[s] >= 3 ? s : null;
  return RANK[s] > (RANK[current] ?? 0) ? s : null;
}
