/** Regras puras de contato: tipo, departamento, estado e utilidade. Sem banco e sem rede. */
export const KIND_LABEL = {
  general: "Contato geral", commercial_phone: "Telefone comercial", department_email: "E-mail de departamento",
  decision_maker: "Decisor identificado", whatsapp_confirmed: "WhatsApp confirmado",
} as const;
export const DEPARTMENT_LABEL = {
  marketing: "Marketing", compras: "Compras", eventos: "Eventos", rh: "RH", administrativo: "Administrativo", outro: "Outro",
} as const;
export const STATUS_LABEL = {
  discovered: "Descoberto", probable: "Provável", validated: "Validado", invalid: "Inválido",
  outdated: "Desatualizado", ineligible: "Não elegível",
} as const;
export type Kind = keyof typeof KIND_LABEL;
export type Department = keyof typeof DEPARTMENT_LABEL;
export type Status = keyof typeof STATUS_LABEL;

export type Contact = {
  id: string; company_id: string | null; name: string; job_title: string | null;
  email: string | null; phone: string | null; source: string;
  kind: Kind; department: Department | null; status: Status; confidence: number | null;
  validated_at: string | null; validation_level: "technical" | "human" | null; created_at: string;
  whatsapp_permission: string; permission_source: string | null; permission_at: string | null;
};
export const CONTACT_COLUMNS = "id,company_id,name,job_title,email,phone,source,kind,department,status,confidence,"
  + "validated_at,validation_level,created_at,whatsapp_permission,permission_source,permission_at";

/** Sem nova observação nem confirmação neste prazo, o contato é tratado como desatualizado. */
export const STALE_DAYS = 180;

const DEPARTMENTS: [Department, RegExp][] = [
  ["compras", /^(compras|suprimentos|cotac(ao|oes)|procurement)([._-]|$|\d)/],
  ["marketing", /^(marketing|mkt|comunicacao)([._-]|$|\d)/],
  ["eventos", /^(eventos?|feiras)([._-]|$|\d)/],
  ["rh", /^(rh|recursoshumanos|pessoas|gente|dp)([._-]|$|\d)/],
  ["administrativo", /^(adm|administrativo|administracao|financeiro)([._-]|$|\d)/],
];
/** Só pelo nome da caixa postal. Não deduz pessoa a partir de "joao.silva@". */
export const departmentOf = (email: string): Department | null => {
  const local = email.split("@")[0].toLowerCase();
  return DEPARTMENTS.find(([, r]) => r.test(local))?.[0] ?? null;
};

export function normalizeEmail(input: string | null | undefined): string | null {
  const e = (input ?? "").trim().toLowerCase();
  if (e.length > 200 || e.includes("..")) return null;
  return /^[a-z0-9._+-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/.test(e) ? e : null;
}

/** WhatsApp só é "confirmado" com permissão registrada, com origem e data. Número publicado não conta. */
export const whatsappConfirmed = (c: Pick<Contact, "phone" | "whatsapp_permission" | "permission_source" | "permission_at">) =>
  Boolean(c.phone && ["transactional", "marketing"].includes(c.whatsapp_permission) && c.permission_source && c.permission_at);

export function effectiveKind(c: Pick<Contact, "kind" | "email" | "department" | "phone" | "whatsapp_permission" | "permission_source" | "permission_at">): Kind {
  if (c.kind === "decision_maker") return "decision_maker";
  if (whatsappConfirmed(c)) return "whatsapp_confirmed";
  if (c.kind !== "whatsapp_confirmed") return c.kind;
  return c.email && c.department ? "department_email" : "general";
}

/** Decisor exige pessoa nomeada, cargo e o endereço da página que mostra isso. */
export function decisionMakerProblem(v: { name: string; jobTitle: string; sourceUrl: string }) {
  if (!/^\p{L}[\p{L}'.-]*(\s+\p{L}[\p{L}'.-]*)+$/u.test(v.name.trim()) || /contato|departamento|telefone|equipe|setor/i.test(v.name)) {
    return "Informe nome e sobrenome da pessoa.";
  }
  if (v.jobTitle.trim().length < 3) return "Informe o cargo.";
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(v.sourceUrl.trim())) return "Informe o link (http ou https) que mostra o nome e o cargo.";
  return null;
}

/** Estado exibido: o gravado, ou desatualizado quando a última observação é antiga. */
export function effectiveStatus(c: Pick<Contact, "status" | "created_at" | "validated_at" | "validation_level">,
  lastSeen: string | null = null, now = new Date()): Status {
  if (!["discovered", "probable", "validated"].includes(c.status)) return c.status;
  const latest = Math.max(...[c.created_at, lastSeen, c.validation_level === "human" ? c.validated_at : null]
    .flatMap((d) => (d ? [Date.parse(d)] : [])));
  return now.getTime() - latest > STALE_DAYS * 86_400_000 ? "outdated" : c.status;
}

export const usableStatus = (s: Status) => s === "discovered" || s === "probable" || s === "validated";

type Rated = Pick<Contact, "status" | "created_at" | "validated_at" | "validation_level" | "email" | "phone"> & { lastSeen?: string | null };
export const isUsable = (c: Rated, now = new Date()) => Boolean(c.email || c.phone) && usableStatus(effectiveStatus(c, c.lastSeen, now));

/** Precisa (re)enriquecer: falta e-mail ou telefone aproveitável, mesmo que existam registros. */
export const needsEnrichment = (contacts: Rated[], now = new Date()) =>
  (["email", "phone"] as const).some((field) => !contacts.some((c) => c[field] && isUsable(c, now)));

/** Registro que nunca passou por verificação (inclusive os anteriores aos estados, todos "descoberto"). */
export const unchecked = (contacts: Pick<Contact, "status" | "validation_level">[]) =>
  contacts.some((c) => c.validation_level === null && c.status !== "ineligible");

const ORDER: Status[] = ["validated", "probable", "discovered"];
/** Melhor contato aproveitável para um canal; nunca devolve inválido, desatualizado ou não elegível. */
export function bestContact<T extends Rated & { confidence: number | null }>(list: T[], field: "email" | "phone", now = new Date()): T | null {
  return list.filter((c) => c[field] && usableStatus(effectiveStatus(c, c.lastSeen, now)))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (b.confidence ?? 0) - (a.confidence ?? 0))[0] ?? null;
}

export type CompanyFacts = { id: string; domain: string | null; cnae: string | null; city: string | null };
export type Ratio = { n: number; total: number };

/** Só contagens do que está gravado. Precisão vem apenas de revisão humana de contatos achados automaticamente. */
export function qualityMetrics(companies: CompanyFacts[], contacts: (Contact & { lastSeen?: string | null })[], now = new Date()) {
  const usable = contacts.filter((c) => isUsable(c, now));
  const withEmail = new Set(usable.filter((c) => c.email).map((c) => c.company_id));
  const withPhone = new Set(usable.filter((c) => c.phone).map((c) => c.company_id));
  const ratio = (test: (c: CompanyFacts) => unknown): Ratio => ({ n: companies.filter(test).length, total: companies.length });
  const auto = contacts.filter((c) => c.source.startsWith("Site:"));
  const human = auto.filter((c) => c.validation_level === "human");
  const right = human.filter((c) => c.status === "validated").length;
  // "Não elegível" e "desatualizado" não significam que o contato foi achado errado.
  const wrong = human.filter((c) => c.status === "invalid").length;
  const byStatus = Object.fromEntries(Object.keys(STATUS_LABEL).map((s) => [s, 0])) as Record<Status, number>;
  for (const c of contacts) byStatus[effectiveStatus(c, c.lastSeen, now)]++;
  return {
    completeness: {
      site: ratio((c) => c.domain), cnae: ratio((c) => c.cnae), city: ratio((c) => c.city),
      email: ratio((c) => withEmail.has(c.id)), phone: ratio((c) => withPhone.has(c.id)),
    },
    precision: { n: right, total: right + wrong } as Ratio,
    automatic: auto.length, contacts: contacts.length, usable: usable.length, byStatus,
  };
}
