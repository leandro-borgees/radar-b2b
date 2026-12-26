import { json, type Fetch } from "./http";
import { effectiveViolations, instagramViolations } from "./placements";
import type { InstagramSpec } from "./spec";

export const META_API_VERSION = "v27.0";
export const META_SCOPES = ["ads_management", "ads_read"];
export const metaUrl = (path: string) => `https://graph.facebook.com/${META_API_VERSION}/${path}`;
export const actId = (id: string) => `act_${id.replace(/\D/g, "")}`;

export const metaGet = <T = Record<string, unknown>>(f: Fetch, token: string, path: string, params: Record<string, string> = {}) =>
  json<T>(f, `${metaUrl(path)}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } }, { read: true });

export function metaPost(f: Fetch, token: string, path: string, params: Record<string, unknown>) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) body.set(k, typeof v === "string" ? v : JSON.stringify(v));
  return json<{ id?: string; success?: boolean }>(f, metaUrl(path),
    { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
}

export const campaignParams = (name: string) => ({
  name, objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: [], is_adset_budget_sharing_enabled: "false",
});

export function adSetParams(name: string, campaignId: string, dailyBudgetCents: number, s: InstagramSpec) {
  const violations = instagramViolations(s);
  if (violations.length) throw new Error(violations.join(" "));
  return {
    name, campaign_id: campaignId, status: "PAUSED", daily_budget: String(dailyBudgetCents),
    billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS", bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: "WEBSITE",
    targeting: {
      geo_locations: { countries: s.countries }, age_min: s.ageMin, age_max: s.ageMax,
      publisher_platforms: [...s.publisher_platforms], instagram_positions: [...s.instagram_positions],
    },
  };
}

export function creativeParams(name: string, pageId: string, instagramUserId: string, s: InstagramSpec) {
  return {
    name,
    object_story_spec: {
      page_id: pageId, instagram_user_id: instagramUserId,
      link_data: {
        link: s.linkUrl, message: s.primaryText, ...(s.headline ? { name: s.headline } : {}),
        ...(s.imageHash ? { image_hash: s.imageHash } : { picture: s.imageUrl }),
        call_to_action: { type: "LEARN_MORE", value: { link: s.linkUrl } },
      },
    },
  };
}

export type Progress = { hash: string; imageHash?: string; campaignId?: string; adSetId?: string; creativeId?: string; adId?: string; adSet?: unknown };

/**
 * Cria a estrutura pausada. Campanha, conjunto e anúncio passam por validate_only
 * antes. Se a Meta recusar "publisher_platforms: instagram" (há nota exigindo
 * facebook), o erro sobe e nada é ajustado: facebook nunca é acrescentado.
 */
export async function publishInstagram(f: Fetch, token: string, input: {
  accountId: string; pageId: string; instagramUserId: string; name: string; dailyBudgetCents: number; spec: InstagramSpec;
  /** Bytes já conferidos da imagem do estúdio. */
  image?: Uint8Array;
}, progress: Progress, save: (p: Progress) => Promise<void>): Promise<Progress> {
  if (!input.pageId || !input.instagramUserId) throw new Error("Configure a Página e o ID do usuário do Instagram na conexão.");
  const violations = instagramViolations(input.spec);
  if (violations.length) throw new Error(violations.join(" "));
  const act = actId(input.accountId);
  const validate = { execution_options: ["validate_only"] };
  const create = async (edge: string, params: Record<string, unknown>) => {
    const r = await metaPost(f, token, `${act}/${edge}`, params);
    if (!r.id) throw new Error(`Meta não retornou o ID em ${edge}.`);
    return r.id;
  };
  const p = { ...progress };
  // Antes de criar qualquer objeto: se o envio da imagem falhar, não sobra campanha órfã.
  if (input.image && !p.imageHash) {
    const r = await metaPost(f, token, `${act}/adimages`, { bytes: Buffer.from(input.image).toString("base64") }) as
      { images?: Record<string, { hash?: string }> };
    p.imageHash = Object.values(r.images ?? {})[0]?.hash;
    if (!p.imageHash) throw new Error("Meta não retornou o hash da imagem enviada.");
    await save(p);
  }
  const spec = p.imageHash ? { ...input.spec, imageHash: p.imageHash } : input.spec;
  if (!p.campaignId) {
    const params = campaignParams(input.name);
    await metaPost(f, token, `${act}/campaigns`, { ...params, ...validate });
    p.campaignId = await create("campaigns", params);
    await save(p);
  }
  if (!p.adSetId) {
    const params = adSetParams(`${input.name} - conjunto`, p.campaignId, input.dailyBudgetCents, input.spec);
    try {
      await metaPost(f, token, `${act}/adsets`, { ...params, execution_options: ["validate_only", "include_recommendations"] });
    } catch (e) {
      throw new Error("A Meta recusou a validação do conjunto só com Instagram; nada foi trocado para incluir Facebook. " +
        (e instanceof Error ? e.message : ""));
    }
    p.adSetId = await create("adsets", params);
    await save(p);
  }
  const check = async () => {
    const adSet = await metaGet(f, token, p.adSetId!, { fields: "targeting,placement_soft_opt_out,status" });
    p.adSet = adSet;
    await save(p);
    const bad = effectiveViolations(adSet);
    if (bad.length) throw new Error(`Posicionamento efetivo reprovado; não ative os objetos pausados. ${bad.join(" ")}`);
  };
  await check();
  if (!p.creativeId) {
    p.creativeId = await create("adcreatives",
      creativeParams(`${input.name} - criativo`, input.pageId, input.instagramUserId, spec));
    await save(p);
  }
  if (!p.adId) {
    const params = { name: `${input.name} - anúncio`, adset_id: p.adSetId, creative: { creative_id: p.creativeId }, status: "PAUSED" };
    await metaPost(f, token, `${act}/ads`, { ...params, ...validate });
    p.adId = await create("ads", params);
    await save(p);
  }
  await check();
  return p;
}
