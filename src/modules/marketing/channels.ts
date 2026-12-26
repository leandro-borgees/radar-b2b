/** Canais de aquisição (seção 17). Regras puras. */
import type { Origin } from "@/modules/crm/types";

export type ChannelDef = {
  key: string; label: string;
  /** Provedor com integração no Radar; null = só importação manual, tarefa assistida ou link. */
  provider: "google_ads" | "instagram_ads" | "whatsapp" | null;
  /** Como o contato entra no Radar. */
  entry: string;
  /** Onde registrar dentro do Radar. */
  href: string;
  /** Endereço oficial, quando conhecido; o usuário pode trocar. */
  link: string | null;
};

const ch = (key: string, label: string, entry: string, href: string, link: string | null = null,
  provider: ChannelDef["provider"] = null): ChannelDef => ({ key, label, entry, href, link, provider });

export const CHANNEL_CATALOG: ChannelDef[] = [
  ch("google_ads", "Google Ads (Pesquisa)", "Formulário de lead por webhook e cliques com gclid no site", "/anuncios", "https://ads.google.com", "google_ads"),
  ch("meta_ads", "Meta Ads", "Formulário de lead por webhook e cliques pagos no site", "/anuncios", "https://adsmanager.facebook.com", "instagram_ads"),
  ch("remarketing", "Remarketing", "UTM com \"remarketing\" na mídia ou na campanha", "/anuncios"),
  ch("seo", "SEO (busca orgânica)", "UTM utm_source=google e utm_medium=organic", "/marketing/canais", "https://search.google.com/search-console"),
  ch("google_business_profile", "Perfil da Empresa no Google", "UTM utm_source=google_business no link do perfil", "/marketing/canais", "https://business.google.com"),
  ch("instagram_organic", "Instagram orgânico", "UTM utm_source=instagram sem mídia paga", "/marketing/canais", "https://www.instagram.com"),
  ch("facebook_organic", "Facebook orgânico", "UTM utm_source=facebook sem mídia paga", "/marketing/canais", "https://www.facebook.com"),
  ch("content", "Conteúdo", "UTM utm_medium=content ou blog", "/estudio"),
  ch("site", "Site e formulários", "Formulário de cotação do site", "/site"),
  ch("email", "E-mail", "Cadastro manual ou UTM utm_medium=email", "/funil"),
  ch("phone", "Ligação", "Cadastro manual da ligação", "/funil"),
  ch("whatsapp", "WhatsApp autorizado", "Mensagens do número conectado", "/whatsapp", null, "whatsapp"),
  ch("linkedin", "LinkedIn", "Registro manual", "/empresas", "https://www.linkedin.com"),
  ch("regional_visits", "Prospecção regional e visitas", "Registro manual da visita", "/empresas"),
  ch("events", "Feiras e networking", "Radar de feiras e importação de expositores", "/radar"),
  ch("referral", "Indicações", "Registro manual", "/funil"),
  ch("repurchase", "Recompra", "Reativação de clientes", "/funil"),
  ch("seasonal", "Campanhas comemorativas", "UTM utm_medium=comemorativa", "/marketing/canais"),
  ch("partnership", "Parcerias", "Registro manual", "/funil"),
  ch("tender", "Licitações", "Compras públicas (PNCP)", "/funil", "https://pncp.gov.br/app/editais"),
  ch("marketplace", "Marketplace e diretórios", "Importação ou registro manual (ex.: Guia Bríndice)", "/empresas"),
];
export const channelDef = (key: string) => CHANNEL_CATALOG.find((c) => c.key === key);

export const STATUS_LABEL = { not_connected: "Não conectado", manual: "Manual", partial: "Parcial", homologated: "Homologado" } as const;
export type ChannelStatus = keyof typeof STATUS_LABEL;

/**
 * Sem API não existe "parcial" nem "homologado"; homologação exige a conta conectada
 * e a confirmação de um proprietário. Devolve o motivo da recusa ou null.
 */
export function statusProblem(def: ChannelDef, status: ChannelStatus, connected: boolean, owner: boolean): string | null {
  if (status === "not_connected" || status === "manual") return null;
  if (!def.provider) return "Canal sem integração: use \"Manual\".";
  if (!connected) return "Conecte e verifique a conta antes de marcar como parcial ou homologado.";
  if (status === "homologated" && !owner) return "Somente o proprietário declara um canal homologado.";
  return null;
}

/** O que a tela mostra: o estado salvo nunca contradiz a conexão atual. connected null = sem integração. */
export function shownStatus(saved: ChannelStatus | undefined, connected: boolean | null): ChannelStatus {
  if (connected === null) return saved ?? "not_connected";
  if (!saved) return connected ? "partial" : "not_connected";
  return !connected && (saved === "partial" || saved === "homologated") ? "not_connected" : saved;
}

const DIRECT: Partial<Record<Origin["channel"], string>> = {
  google_ads: "google_ads", instagram_ads: "meta_ads", meta_ads: "meta_ads", site: "site", whatsapp: "whatsapp",
  email: "email", phone: "phone", linkedin: "linkedin", visit: "regional_visits", event: "events",
  referral: "referral", repurchase: "repurchase", partnership: "partnership", tender: "tender", marketplace: "marketplace",
};

/** Canal do catálogo a partir da origem. null = origem sem canal identificado. */
export function classify(origin: Partial<Origin> | null | undefined): string | null {
  if (!origin) return null;
  const low = (v?: string) => (v ?? "").toLowerCase();
  const source = low(origin.utm_source), medium = low(origin.utm_medium);
  const paid = /cpc|ppc|paid|ads/.test(medium);
  if (/remarketing|retargeting/.test(`${medium} ${low(origin.utm_campaign)}`)) return "remarketing";
  if (/sazonal|comemorativ/.test(medium)) return "seasonal";
  if (origin.channel === "google_ads" || origin.channel === "instagram_ads" || origin.channel === "meta_ads") return DIRECT[origin.channel]!;
  if (["google_business", "googlebusiness", "gbp", "gmb"].includes(source)) return "google_business_profile";
  if (medium === "organic" && ["google", "bing"].includes(source)) return "seo";
  if (["instagram", "ig"].includes(source) && !paid) return "instagram_organic";
  if (source === "facebook" && !paid) return "facebook_organic";
  if (source === "linkedin") return "linkedin";
  if (medium === "content" || medium === "blog") return "content";
  if (medium === "email") return "email";
  return (origin.channel && DIRECT[origin.channel]) || null;
}
