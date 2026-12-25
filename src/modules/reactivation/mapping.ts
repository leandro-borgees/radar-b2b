import { createHash } from "node:crypto";
import { phoneE164, toCents } from "@/lib/format";

export const KINDS = ["protected", "accounts", "contacts", "orders"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = { protected: "Carteira protegida (parceiro)", accounts: "Contas (empresas)", contacts: "Contatos", orders: "Pedidos anteriores" };

type FieldDef = { key: string; label: string; required?: boolean; aliases: string[] };
const company: FieldDef = { key: "company", label: "Empresa", aliases: ["empresa", "cliente", "razao social", "nome fantasia", "conta"] };
const doc: FieldDef = { key: "document", label: "CNPJ/CPF", aliases: ["cnpj", "cpf", "documento", "cnpj cpf", "cpf cnpj"] };
const person: FieldDef[] = [
  { key: "phone", label: "Telefone", aliases: ["telefone", "celular", "whatsapp", "fone"] },
  { key: "email", label: "E-mail", aliases: ["email", "e mail"] },
];
const site: FieldDef = { key: "domain", label: "Site/domínio", aliases: ["site", "dominio", "website"] };
export const FIELDS: Record<Kind, FieldDef[]> = {
  protected: [{ key: "company", label: "Nome da conta", required: true, aliases: [...company.aliases.filter((a) => a !== "nome fantasia"), "nome", "nome fantasia"] },
    doc, site,
    { key: "aliases", label: "Outros nomes (separe com ;)", aliases: ["outros nomes", "apelidos", "nome fantasia"] },
    { key: "rules", label: "Regras", aliases: ["regras", "observacoes", "observacao"] }],
  accounts: [{ ...company, required: true }, doc,
    site,
    { key: "city", label: "Cidade", aliases: ["cidade", "municipio"] },
    { key: "state", label: "UF", aliases: ["uf", "estado"] }],
  contacts: [{ key: "name", label: "Nome", required: true, aliases: ["nome", "contato", "nome do contato"] }, ...person, company, doc],
  orders: [{ ...company, required: true }, doc,
    { key: "name", label: "Nome do contato", aliases: ["contato", "nome do contato", "comprador"] }, ...person,
    { key: "order_id", label: "Número do pedido", aliases: ["pedido", "numero do pedido", "id do pedido", "n pedido"] },
    { key: "date", label: "Data do pedido", required: true, aliases: ["data", "data do pedido", "emissao"] },
    { key: "item", label: "Item", required: true, aliases: ["item", "produto", "descricao"] },
    { key: "quantity", label: "Quantidade", aliases: ["quantidade", "qtd", "qtde"] },
    { key: "event", label: "Evento", aliases: ["evento", "feira"] },
    { key: "art", label: "Referência da arte", aliases: ["arte", "referencia da arte", "logo"] },
    { key: "amount", label: "Valor total da linha", aliases: ["valor", "valor total", "total"] }],
};
export type Mapping = Record<string, number>;
export const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function autoMapping(kind: Kind, header: string[]): Mapping {
  const names = header.map(normalize), map: Mapping = {};
  for (const f of FIELDS[kind]) {
    const i = [normalize(f.label), ...f.aliases].map((a) => names.indexOf(a)).find((x) => x >= 0);
    if (i !== undefined) map[f.key] = i;
  }
  return map;
}

/** Cabeçalho do modelo para download: os próprios rótulos, que o mapeamento automático reconhece. */
export const templateHeader = (kind: Kind) => FIELDS[kind].map((f) => f.label);

/** Mesma forma que o cadastro manual grava: sem protocolo, "www." nem caminho. null se inválido. */
export function normalizeDomain(v: string) {
  const d = v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  // Rede social não identifica empresa: uniria (ou bloquearia) empresas diferentes.
  if (/(^|\.)(instagram|facebook|linkedin|tiktok|youtube|linktr)\.(com|ee)$|^(wa\.me|gmail\.com|hotmail\.com|outlook\.com)$/.test(d)) return null;
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : null;
}

export function parseDay(v: string): string | null {
  const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v), iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!br && !iso) return null;
  const [y, m, d] = br ? [br[3], br[2], br[1]] : [iso![1], iso![2], iso![3]];
  const out = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = new Date(`${out}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(out) && +y >= 1990 && +y <= 2100 ? out : null;
}

export type Row = {
  line: number; company?: string; document?: string; domain?: string; city?: string; state?: string;
  name?: string; phone?: string; email?: string; orderId?: string; date?: string; item?: string;
  quantity?: number; event?: string; art?: string; amountCents?: number; externalKey?: string; aliases?: string[]; rules?: string;
};
export type RowError = { line: number; message: string };

/**
 * Chave estável entre arquivos: nunca usa linha nem lote. Com número do pedido:
 * pedido + item. Sem número: empresa (nome) + data + item + quantidade.
 */
export function externalKey(r: Pick<Row, "orderId" | "company" | "date" | "item" | "quantity">) {
  const parts = r.orderId ? ["p", normalize(r.orderId), normalize(r.item ?? "")]
    : ["h", normalize(r.company ?? ""), r.date ?? "", normalize(r.item ?? ""), String(r.quantity ?? "")];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export function validateRows(kind: Kind, data: string[][], map: Mapping) {
  const rows: Row[] = [], errors: RowError[] = [], seen = new Set<string>();
  const missing = FIELDS[kind].filter((f) => f.required && map[f.key] === undefined).map((f) => f.label);
  if (missing.length) return { rows, errors: [{ line: 1, message: `Mapeie as colunas obrigatórias: ${missing.join(", ")}.` }] };
  data.forEach((cells, index) => {
    const line = index + 2;
    const get = (k: string) => (map[k] === undefined ? "" : (cells[map[k]] ?? "").trim().slice(0, 300));
    const problems: string[] = [];
    for (const f of FIELDS[kind]) if (f.required && !get(f.key)) problems.push(`${f.label} vazio`);
    const r: Row = { line };
    for (const k of ["company", "city", "state", "name", "item", "event", "art"] as const) if (get(k)) r[k] = get(k);
    if (get("order_id")) r.orderId = get("order_id");
    const document = get("document");
    if (document) {
      // Planilha numérica perde os zeros à esquerda do CNPJ.
      const digits = /^\d{12,13}$/.test(document) ? document.padStart(14, "0") : document.replace(/\D/g, "");
      if (/^[\d.\-/ ]+$/.test(document) && (digits.length === 11 || digits.length === 14)) r.document = digits;
      else problems.push("CNPJ/CPF precisa ter 11 ou 14 dígitos (formate a coluna como texto)");
    }
    const domain = get("domain");
    if (domain) { const d = normalizeDomain(domain); if (d) r.domain = d; else problems.push("site/domínio inválido (use o site da empresa, não rede social ou e-mail)"); }
    // Sem o corte de 300 caracteres de get(): cortar um nome o deixaria sem proteção.
    const raw = (k: string) => (map[k] === undefined ? "" : (cells[map[k]] ?? "").trim());
    const aliases = raw("aliases").split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
    if (aliases.length > 30 || aliases.some((a) => a.length > 120)) problems.push("outros nomes: no máximo 30, com até 120 caracteres cada");
    else if (aliases.length) r.aliases = aliases;
    const rules = raw("rules");
    if (rules.length > 1000) problems.push("regras com mais de 1000 caracteres");
    else if (rules) r.rules = rules;
    const phone = get("phone");
    if (phone) { const p = phoneE164(phone); if (p) r.phone = p; else problems.push("telefone inválido"); }
    const email = get("email").toLowerCase();
    if (email) { if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) r.email = email; else problems.push("e-mail inválido"); }
    const day = get("date");
    if (day) { const d = parseDay(day); if (d) r.date = d; else problems.push("data inválida (use DD/MM/AAAA)"); }
    const qty = get("quantity");
    if (qty) {
      const n = /^(\d+|\d{1,3}(\.\d{3})+)$/.test(qty) ? Number(qty.replace(/\./g, "")) : 0;
      if (n > 0 && n <= 2147483647) r.quantity = n; else problems.push("quantidade inválida");
    }
    const amount = get("amount");
    if (amount) { const c = toCents(amount); if (c !== null) r.amountCents = c; else problems.push("valor inválido"); }
    if (kind === "orders" && !problems.length) {
      r.externalKey = externalKey(r);
      if (seen.has(r.externalKey)) problems.push("pedido repetido no próprio arquivo");
      seen.add(r.externalKey);
    }
    if (problems.length) errors.push({ line, message: problems.join("; ") }); else rows.push(r);
  });
  return { rows, errors };
}
