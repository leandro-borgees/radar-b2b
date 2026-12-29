/**
 * Situação de cada provedor a partir das variáveis de ambiente e das conexões salvas. Só devolve NOMES
 * de variáveis, nunca valores. "Configurado" não quer dizer testado nem homologado.
 */
type Env = Record<string, string | undefined>;
export type ProviderKey = "base" | "anthropic" | "openai" | "resend" | "whatsapp" | "google_ads" | "meta_ads" | "runway";
export type ProviderStatus = "nao_conectado" | "configurado" | "simulado" | "falha";
export type SavedConnection = { provider: string; status: string };
export type ProviderView = {
  key: ProviderKey; name: string; status: ProviderStatus;
  /** Variáveis obrigatórias ausentes. */
  missing: string[];
  /** O que mais falta ou fica desligado. */
  pending: string[];
  href: string; hrefLabel: string;
  /** Há teste de leitura nesta tela. Os demais são testados na tela de destino. */
  testable: boolean;
};

export const STATUS_LABEL: Record<ProviderStatus, string> = {
  nao_conectado: "Não conectado", configurado: "Configurado", simulado: "Simulado", falha: "Falha",
};

export function providerViews(env: Env, connections: SavedConnection[], failed?: string): ProviderView[] {
  const absent = (...names: string[]) => names.filter((n) => !env[n]);
  const on = (name: string) => env[name] === "true";
  const https = (env.NEXT_PUBLIC_APP_URL ?? "").startsWith("https://");
  const saved = (provider: string) => {
    const mine = connections.filter((c) => c.provider === provider).map((c) => c.status);
    return mine.includes("error") ? "error" : mine.includes("connected") ? "connected" : mine.includes("demo") ? "demo" : null;
  };
  const oauth = (provider: string, missing: string[]): ProviderStatus => {
    const s = saved(provider);
    if (s === "error") return "falha";
    if (s === "demo") return "simulado";
    return missing.length || !s ? "nao_conectado" : "configurado";
  };
  const account = (provider: string) => (saved(provider) ? [] : ["Cadastrar e autorizar a conta"]);
  const ads = on("ALLOW_LIVE_ADS") ? [] : ["ALLOW_LIVE_ADS desligada: nada muda nas campanhas"];
  const list: Omit<ProviderView, "testable">[] = [];
  const add = (key: ProviderKey, name: string, status: ProviderStatus, missing: string[], pending: string[], href: string, hrefLabel: string) =>
    list.push({ key, name, status: failed === key ? "falha" : status, missing, pending, href, hrefLabel });

  const base = absent("NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SERVICE_ROLE_KEY",
    "APP_ENCRYPTION_KEY", "NEXT_PUBLIC_APP_URL", "CRON_SECRET");
  add("base", "Base do sistema (Supabase, chaves e cron)", base.length ? "nao_conectado" : "configurado", base,
    https ? [] : ["NEXT_PUBLIC_APP_URL sem https: links públicos e envio real não funcionam"], "/configuracoes/saude", "Saúde do sistema");

  const anthropic = absent("ANTHROPIC_API_KEY");
  add("anthropic", "Anthropic (IA e pesquisa na web)", anthropic.length ? "nao_conectado" : "configurado", anthropic,
    anthropic.length ? ["Sem a chave: regras simples e sem pesquisa na web"] : [], "/sinais/pesquisas", "Pesquisas");

  const model = !!(env.OPENAI_MODEL || env.OPENAI_IMAGE_MODEL);
  const openai = [...absent("OPENAI_API_KEY"), ...(model ? [] : ["OPENAI_MODEL", "OPENAI_IMAGE_MODEL"])];
  add("openai", "OpenAI (texto e imagem, opcional)", openai.length ? "nao_conectado" : "configurado", openai,
    [...(env.OPENAI_IMAGE_MODEL && !on("ALLOW_LIVE_MEDIA") ? ["ALLOW_LIVE_MEDIA desligada: nenhuma imagem é gerada"] : [])],
    "/estudio", "Estúdio");

  const resend = absent("RESEND_API_KEY");
  const mailLive = on("ALLOW_LIVE_SEND") && https && !!env.APP_ENCRYPTION_KEY;
  add("resend", "E-mail (Resend)", resend.length ? "nao_conectado" : mailLive ? "configurado" : "simulado", resend, [
    ...(on("ALLOW_LIVE_SEND") ? [] : ["ALLOW_LIVE_SEND desligada: nada sai"]),
    ...(https && env.APP_ENCRYPTION_KEY ? [] : ["Exige NEXT_PUBLIC_APP_URL com https e APP_ENCRYPTION_KEY"]),
    ...(env.RESEND_WEBHOOK_SECRET ? [] : ["RESEND_WEBHOOK_SECRET ausente: sem retorno de entrega e respostas"]),
    "Conferir remetente e domínio verificado",
  ], "/configuracoes/email", "E-mail e expediente");

  const whatsapp = absent("WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "APP_ENCRYPTION_KEY");
  const wa = oauth("whatsapp", whatsapp);
  add("whatsapp", "WhatsApp Cloud API", wa === "configurado" && !on("ALLOW_LIVE_SEND") ? "simulado" : wa, whatsapp,
    [...(saved("whatsapp") ? [] : ["Conectar o número"]), ...(on("ALLOW_LIVE_SEND") ? [] : ["ALLOW_LIVE_SEND desligada: nada sai"])],
    "/whatsapp/conexao", "Conexão e verificação de saúde");

  const google = absent("GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN", "APP_ENCRYPTION_KEY");
  add("google_ads", "Google Ads", oauth("google_ads", google), google, [...account("google_ads"), ...ads],
    "/anuncios/conexoes", "Contas de anúncios e verificação de saúde");

  const meta = absent("META_APP_ID", "META_APP_SECRET", "APP_ENCRYPTION_KEY");
  add("meta_ads", "Meta (anúncios e leads)", oauth("instagram_ads", meta), meta,
    [...account("instagram_ads"), ...ads, ...(env.META_LEADS_VERIFY_TOKEN ? [] : ["META_LEADS_VERIFY_TOKEN ausente: sem leads de formulário"])],
    "/anuncios/conexoes", "Contas de anúncios e verificação de saúde");

  const runway = [...(env.VIDEO_PROVIDER === "runway" ? [] : ["VIDEO_PROVIDER"]), ...absent("RUNWAYML_API_SECRET")];
  add("runway", "Vídeo (Runway, opcional)", runway.length ? "nao_conectado" : "configurado", runway, [
    ...(on("ALLOW_LIVE_MEDIA") ? [] : ["ALLOW_LIVE_MEDIA desligada: nenhum vídeo é gerado"]),
    "O armazenamento precisa aceitar video/mp4 (migração 0025)",
  ], "/estudio", "Estúdio");

  return list.map((p) => ({ ...p, testable: p.key in PROBES && !p.missing.includes(PROBES[p.key]!.key) }));
}

/** Chamadas só de leitura: não enviam mensagem, não geram conteúdo e não alteram nada no provedor. */
const PROBES: Partial<Record<ProviderKey, { key: string; url: string; headers: (k: string) => Record<string, string> }>> = {
  anthropic: { key: "ANTHROPIC_API_KEY", url: "https://api.anthropic.com/v1/models?limit=1",
    headers: (k) => ({ "x-api-key": k, "anthropic-version": "2023-06-01" }) },
  openai: { key: "OPENAI_API_KEY", url: "https://api.openai.com/v1/models", headers: (k) => ({ authorization: `Bearer ${k}` }) },
  resend: { key: "RESEND_API_KEY", url: "https://api.resend.com/domains", headers: (k) => ({ authorization: `Bearer ${k}` }) },
  runway: { key: "RUNWAYML_API_SECRET", url: "https://api.dev.runwayml.com/v1/organization",
    headers: (k) => ({ authorization: `Bearer ${k}`, "X-Runway-Version": "2024-11-06" }) },
};

export type ProviderTest = { at: string; ok: boolean; message: string };
/** Último teste por provedor, em radar_settings.channels.provider_tests. */
export function lastTests(channels: unknown): Partial<Record<ProviderKey, ProviderTest>> {
  return (channels as { provider_tests?: Partial<Record<ProviderKey, ProviderTest>> } | null)?.provider_tests ?? {};
}
/** Grava só data, resultado e a mensagem fixa de `probe` (sem chave nem corpo). Provedor sem teste não muda nada. */
export function withTest(channels: unknown, provider: string, r: { ok: boolean; message: string }, at = new Date()) {
  const current = (channels ?? {}) as Record<string, unknown>;
  if (!Object.hasOwn(PROBES, provider)) return current;
  return { ...current, provider_tests: { ...lastTests(current), [provider]: { at: at.toISOString(), ok: r.ok, message: r.message } } };
}

/** A mensagem traz só o código HTTP: o corpo da resposta pode repetir parte da chave. */
export async function probe(provider: string, env: Env, request: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const p = Object.hasOwn(PROBES, provider) ? PROBES[provider as ProviderKey] : undefined;
  if (!p) return { ok: false, message: "Este provedor não tem teste nesta tela." };
  const key = env[p.key];
  if (!key) return { ok: false, message: `Variável ausente: ${p.key}` };
  try {
    const res = await request(p.url, { headers: p.headers(key), signal: AbortSignal.timeout(10_000) });
    if (res.ok) return { ok: true, message: "O provedor aceitou a chave. Nada foi enviado nem gerado." };
    const body = await res.json().catch(() => null) as { name?: string } | null;
    // Chave do Resend só de envio não lê domínios: não prova que esteja errada.
    if (body?.name === "restricted_api_key") return { ok: true, message: "Chave restrita a envio: aceita pelo provedor, mas sem leitura para conferir o domínio." };
    return { ok: false, message: `O provedor recusou o teste (HTTP ${res.status}).` };
  } catch {
    return { ok: false, message: "Sem resposta do provedor (rede ou tempo esgotado)." };
  }
}
