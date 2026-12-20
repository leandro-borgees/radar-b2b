import { toCents } from "@/lib/format";
import { ALLOWED_POSITIONS } from "./placements";
import { SUGGESTED_KEYWORDS, type Channel, type GoogleSpec, type InstagramSpec } from "./spec";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const lines = (f: FormData, k: string) => text(f, k).split("\n").map((s) => s.trim()).filter(Boolean);
const list = (f: FormData, k: string) => text(f, k).split(/[\s,;]+/).filter(Boolean);

export function initialSpec(channel: Channel): GoogleSpec | InstagramSpec {
  if (channel === "google_search") {
    return {
      geoTargetIds: [], languageId: "1014", searchPartners: false, cpcBidCents: 0, negatives: [],
      adGroups: [{
        name: "Eventos e atacado", keywords: SUGGESTED_KEYWORDS.map((k) => `"${k}"`), negatives: [],
        finalUrl: "", path1: "", path2: "", headlines: [], descriptions: [],
      }],
    };
  }
  return {
    destination: "website", linkUrl: "", primaryText: "", headline: "", imageHash: "", imageUrl: "",
    countries: ["BR"], ageMin: 18, ageMax: 65,
    publisher_platforms: ["instagram"], instagram_positions: [...ALLOWED_POSITIONS],
  };
}

export function specFromForm(channel: Channel, f: FormData): GoogleSpec | InstagramSpec {
  if (channel === "google_search") {
    const count = Math.min(Number(text(f, "groups")) || 0, 20);
    const adGroups = Array.from({ length: count }, (_, i) => ({
      name: text(f, `g${i}_name`), keywords: lines(f, `g${i}_keywords`), negatives: lines(f, `g${i}_negatives`),
      finalUrl: text(f, `g${i}_url`), path1: text(f, `g${i}_path1`), path2: text(f, `g${i}_path2`),
      headlines: lines(f, `g${i}_headlines`), descriptions: lines(f, `g${i}_descriptions`),
    })).filter((g) => g.name || g.keywords.length || g.headlines.length);
    return {
      geoTargetIds: list(f, "geo"), languageId: text(f, "language") || "1014", searchPartners: f.get("partners") === "on",
      cpcBidCents: toCents(text(f, "cpc")) ?? 0, negatives: lines(f, "negatives"), adGroups,
    };
  }
  return {
    destination: text(f, "destination") === "whatsapp" ? "whatsapp" : "website",
    linkUrl: text(f, "linkUrl"), primaryText: text(f, "primaryText"), headline: text(f, "headline"),
    imageHash: text(f, "imageHash"), imageUrl: text(f, "imageUrl"),
    countries: list(f, "countries").map((c) => c.toUpperCase()),
    ageMin: Math.trunc(Number(text(f, "ageMin"))) || 18, ageMax: Math.trunc(Number(text(f, "ageMax"))) || 65,
    // Plataforma fixa no servidor; o formulário só escolhe posições do Instagram.
    publisher_platforms: ["instagram"],
    instagram_positions: f.getAll("positions").map(String).filter((p) => (ALLOWED_POSITIONS as readonly string[]).includes(p)),
  };
}
