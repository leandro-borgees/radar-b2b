import { json, type Fetch } from "./http";
import { parseKeyword, type GoogleSpec } from "./spec";

export const GOOGLE_API_VERSION = "v26";
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/adwords", "https://www.googleapis.com/auth/datamanager"];
export const digits = (v: string) => v.replace(/\D/g, "");
export const centsToMicros = (cents: number) => cents * 10_000;
export const microsToCents = (micros: string | number | undefined) => Math.round(Number(micros ?? 0) / 10_000);

export type GoogleAuth = { accessToken: string; loginCustomerId?: string; developerToken?: string };

const headers = (a: GoogleAuth): Record<string, string> => ({
  authorization: `Bearer ${a.accessToken}`,
  "content-type": "application/json",
  ...(a.loginCustomerId ? { "login-customer-id": digits(a.loginCustomerId) } : {}),
  ...(a.developerToken ? { "developer-token": a.developerToken } : {}),
});

/**
 * Operações de um único googleAds:mutate (atômico), com nomes temporários.
 * A campanha nasce PAUSED; Display e parceiros de pesquisa desligados por padrão.
 */
export function campaignOperations(customerId: string, name: string, dailyBudgetCents: number, spec: GoogleSpec) {
  const cid = digits(customerId);
  const rn = (kind: string, id: number) => `customers/${cid}/${kind}/${id}`;
  const budget = rn("campaignBudgets", -1);
  const campaign = rn("campaigns", -2);
  const ops: Record<string, unknown>[] = [
    { campaignBudgetOperation: { create: {
      resourceName: budget, name: `${name} - verba`, deliveryMethod: "STANDARD",
      amountMicros: String(centsToMicros(dailyBudgetCents)), explicitlyShared: false,
    } } },
    { campaignOperation: { create: {
      resourceName: campaign, name, advertisingChannelType: "SEARCH", status: "PAUSED",
      campaignBudget: budget, manualCpc: {},
      networkSettings: {
        targetGoogleSearch: true, targetSearchNetwork: spec.searchPartners,
        targetContentNetwork: false, targetPartnerSearchNetwork: false,
      },
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
    } } },
    ...spec.geoTargetIds.map((id) => ({ campaignCriterionOperation: { create: {
      campaign, location: { geoTargetConstant: `geoTargetConstants/${id}` },
    } } })),
    { campaignCriterionOperation: { create: {
      campaign, language: { languageConstant: `languageConstants/${spec.languageId}` },
    } } },
  ];
  spec.adGroups.forEach((g, i) => {
    const adGroup = rn("adGroups", -(i + 3));
    ops.push({ adGroupOperation: { create: {
      resourceName: adGroup, name: g.name, campaign, status: "ENABLED", type: "SEARCH_STANDARD",
      cpcBidMicros: String(centsToMicros(spec.cpcBidCents)),
    } } });
    const criterion = (line: string, negative: boolean) => ({ adGroupCriterionOperation: { create: {
      adGroup, keyword: parseKeyword(line), ...(negative ? { negative: true } : { status: "ENABLED" }),
    } } });
    ops.push(...g.keywords.map((k) => criterion(k, false)));
    // Negativas da campanha são repetidas em cada grupo (negativa por grupo é o formato confirmado).
    ops.push(...[...new Set([...spec.negatives, ...g.negatives])].map((k) => criterion(k, true)));
    ops.push({ adGroupAdOperation: { create: {
      adGroup, status: "ENABLED", ad: {
        finalUrls: [g.finalUrl],
        responsiveSearchAd: {
          headlines: g.headlines.map((text) => ({ text })),
          descriptions: g.descriptions.map((text) => ({ text })),
          ...(g.path1 ? { path1: g.path1 } : {}),
          ...(g.path2 ? { path2: g.path2 } : {}),
        },
      },
    } } });
  });
  return ops;
}

export type MutateResponse = { mutateOperationResponses?: Record<string, { resourceName?: string }>[] };

export const mutate = (f: Fetch, auth: GoogleAuth, customerId: string, mutateOperations: unknown[], validateOnly: boolean) =>
  json<MutateResponse>(f,
    `https://googleads.googleapis.com/${GOOGLE_API_VERSION}/customers/${digits(customerId)}/googleAds:mutate`,
    { method: "POST", headers: headers(auth), body: JSON.stringify({ mutateOperations, validateOnly }) });

/** GAQL paginado por pageToken. */
export async function search<T>(f: Fetch, auth: GoogleAuth, customerId: string, query: string): Promise<T[]> {
  const out: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 100; page++) {
    const r: { results?: T[]; nextPageToken?: string } = await json(f,
      `https://googleads.googleapis.com/${GOOGLE_API_VERSION}/customers/${digits(customerId)}/googleAds:search`,
      { method: "POST", headers: headers(auth), body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }) }, { read: true });
    out.push(...(r.results ?? []));
    pageToken = r.nextPageToken;
    if (!pageToken) return out;
  }
  throw new Error("Consulta grande demais: reduza o período.");
}
