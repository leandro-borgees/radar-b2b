export const ROLES = ["owner", "commercial_manager", "sales", "media", "production", "finance", "partner"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  owner: "Proprietário",
  commercial_manager: "Gestão comercial",
  sales: "Vendedor/atendente",
  media: "Mídia",
  production: "Produção",
  finance: "Financeiro",
  partner: "Parceiro fabricante",
};
export const COMMERCIAL: Role[] = ["owner", "commercial_manager", "sales"];

export const NAV_GROUPS: { label: string; items: { href: string; label: string; roles: Role[] }[] }[] = [
  { label: "Central de comando", items: [
    { href: "/leads", label: "Leads novos", roles: COMMERCIAL },
    { href: "/inicio", label: "Visão geral", roles: [...ROLES] },
    { href: "/assistente", label: "Radar IA", roles: COMMERCIAL },
  ] },
  { label: "Inteligência", items: [
    { href: "/radar", label: "Radar de eventos", roles: COMMERCIAL },
    { href: "/sinais", label: "Sinais", roles: COMMERCIAL },
    { href: "/empresas/localizar", label: "Localizar empresas", roles: COMMERCIAL },
    { href: "/empresas/prospectar", label: "Para prospectar", roles: COMMERCIAL },
  ] },
  { label: "Comercial", items: [
    { href: "/hoje", label: "Central comercial", roles: COMMERCIAL },
    { href: "/vendas", label: "Fila de contato", roles: COMMERCIAL },
    { href: "/funil", label: "Funil", roles: COMMERCIAL },
    { href: "/empresas", label: "Empresas e contatos", roles: COMMERCIAL },
    { href: "/cadencias", label: "Cadências", roles: COMMERCIAL },
    { href: "/whatsapp", label: "WhatsApp", roles: COMMERCIAL },
    { href: "/cotacoes", label: "Cotações e propostas", roles: [...COMMERCIAL, "finance"] },
  ] },
  { label: "Marketing", items: [
    { href: "/marketing", label: "Canais e atribuição", roles: ["owner", "commercial_manager", "media"] },
    { href: "/anuncios", label: "Anúncios", roles: ["owner", "commercial_manager", "media"] },
  ] },
  { label: "Operação", items: [
    { href: "/catalogo", label: "Catálogo", roles: [...COMMERCIAL, "media"] },
    { href: "/kits", label: "Kits", roles: [...COMMERCIAL, "media"] },
    { href: "/artes", label: "Artes", roles: [...COMMERCIAL, "production"] },
    { href: "/producao", label: "Produção", roles: ["owner", "commercial_manager", "sales", "production", "finance", "partner"] },
  ] },
  { label: "Administração", items: [
    { href: "/agentes", label: "Agentes de IA", roles: COMMERCIAL },
    { href: "/relatorios", label: "Relatórios", roles: ["owner", "commercial_manager", "finance", "media"] },
    { href: "/configuracoes", label: "Equipe e configurações", roles: ["owner", "commercial_manager"] },
  ] },
];
// Fora do menu (redesenho v2), mas continua existindo e alcançável pela busca `Ctrl+K` e por link direto.
const SEARCH_ONLY: { href: string; label: string; roles: Role[] }[] = [
  { href: "/carteira", label: "Carteira e pós-venda", roles: COMMERCIAL },
];
export const NAV = [...NAV_GROUPS.flatMap((g) => g.items), ...SEARCH_ONLY];
