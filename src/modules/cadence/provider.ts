/**
 * Adaptador de e-mail: interface comum e um provedor por HTTP (Resend), sem SDK.
 * Referências (conferidas em 26/12/2026): resend.com/docs/api-reference/emails/send-email,
 * resend.com/docs/webhooks e docs.svix.com/receiving/verifying-payloads/how-manual.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type Mail = {
  from: string; to: string; subject: string; text: string; replyTo?: string;
  headers?: Record<string, string>; tags?: { name: string; value: string }[]; idempotencyKey: string;
};
/** rejected: não saiu; rate_limited: não saiu, tentar depois; uncertain: pode ter saído. */
export type SendResult = { ok: true; id: string } | { ok: false; kind: "rejected" | "rate_limited" | "uncertain"; error: string };
export type EmailProvider = {
  name: string;
  /** false = os termos do provedor proíbem e-mail sem consentimento ou relação prévia. */
  allowsCold: boolean;
  send(mail: Mail): Promise<SendResult>;
};

export function resend(apiKey: string, request: typeof fetch = fetch): EmailProvider {
  return {
    name: "resend",
    // resend.com/legal/acceptable-use proíbe prospecção fria e listas coletadas.
    allowsCold: false,
    async send(m) {
      try {
        const res = await request("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "idempotency-key": m.idempotencyKey },
          body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, text: m.text, reply_to: m.replyTo, headers: m.headers, tags: m.tags }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = await res.json().catch(() => null) as { id?: string; message?: string } | null;
        if (res.ok && body?.id) return { ok: true, id: body.id };
        const error = `HTTP ${res.status}${body?.message ? `: ${body.message}` : ""}`.slice(0, 300);
        if (res.status === 429) return { ok: false, kind: "rate_limited", error };
        // 409: a mesma chave ainda está em processamento.
        return { ok: false, kind: res.ok || res.status >= 500 || res.status === 409 ? "uncertain" : "rejected", error };
      } catch (e) {
        return { ok: false, kind: "uncertain", error: (e instanceof Error ? e.message : "falha de rede").slice(0, 300) };
      }
    },
  };
}

export type ReceivedMail = { ok: true; from: string; subject: string; text: string } | { ok: false; retry: boolean; error: string };

/**
 * Conteúdo de uma resposta: o webhook "email.received" traz só metadados.
 * resend.com/docs/api-reference/emails/retrieve-received-email (conferido em 26/12/2026).
 * Tudo que volta daqui é dado externo não confiável.
 */
export async function fetchReceived(apiKey: string, id: string, request: typeof fetch = fetch): Promise<ReceivedMail> {
  if (!/^[\w-]{1,80}$/.test(id)) return { ok: false, retry: false, error: "Identificador inválido" };
  try {
    const res = await request(`https://api.resend.com/emails/receiving/${id}`, {
      headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false, retry: res.status === 429 || res.status >= 500, error: `HTTP ${res.status}` };
    const b = await res.json() as { from?: unknown; subject?: unknown; text?: unknown; html?: unknown };
    const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    const text = str(b.text, 50_000) || str(b.html, 200_000).replace(/<(style|script|blockquote)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, "\n").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ");
    return { ok: true, from: str(b.from, 320), subject: str(b.subject, 300), text };
  } catch (e) {
    return { ok: false, retry: true, error: (e instanceof Error ? e.message : "falha de rede").slice(0, 200) };
  }
}

/** Assinatura Svix: HMAC-SHA256 de "id.timestamp.corpo", com tolerância de 5 minutos. */
export function verifyWebhook(raw: string, headers: Headers, secret: string, now = Date.now()) {
  const id = headers.get("svix-id"), at = headers.get("svix-timestamp"), given = headers.get("svix-signature");
  if (!secret || !id || !at || !given) return false;
  if (!(Math.abs(now / 1000 - Number(at)) <= 300)) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${id}.${at}.${raw}`).digest();
  return given.split(" ").some((part) => {
    const [version, signature = ""] = part.split(",");
    const got = Buffer.from(signature, "base64");
    return version === "v1" && got.length === expected.length && timingSafeEqual(got, expected);
  });
}

export type MailEvent = {
  type: "delivered" | "bounced" | "complained" | "failed" | "received" | "ignored";
  emailId: string | null; outreachId: string | null; permanent: boolean; from: string; to: string[];
};

export function parseEvent(payload: unknown): MailEvent {
  const p = (payload ?? {}) as { type?: string; data?: {
    email_id?: string; from?: string; to?: string[]; received_for?: string[];
    tags?: Record<string, string> | { name: string; value: string }[]; bounce?: { type?: string };
  } };
  const d = p.data ?? {};
  const tags = Array.isArray(d.tags) ? Object.fromEntries(d.tags.map((t) => [t.name, t.value])) : d.tags ?? {};
  const type = ({
    "email.delivered": "delivered", "email.bounced": "bounced", "email.suppressed": "bounced",
    "email.complained": "complained", "email.failed": "failed", "email.received": "received",
  } as const)[p.type as "email.delivered"] ?? "ignored";
  return {
    type, emailId: d.email_id ?? null, outreachId: tags.outreach_id ?? null,
    permanent: d.bounce?.type !== "Transient",
    from: d.from ?? "", to: [...(d.to ?? []), ...(d.received_for ?? [])],
  };
}
