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
    { href: "/inicio", label: "Visão geral", roles: [...ROLES] },
    { href: "/comando", label: "Central de comando", roles: COMMERCIAL },
    { href: "/assistente", label: "Radar IA", roles: COMMERCIAL },
  ] },
  { label: "Inteligência", items: [
    { href: "/radar", label: "Radar de eventos", roles: COMMERCIAL },
    { href: "/sinais", label: "Sinais", roles: COMMERCIAL },
    { href: "/empresas/localizar", label: "Localizar empresas", roles: COMMERCIAL },
    { href: "/calendario", label: "Calendário", roles: [...COMMERCIAL, "media"] },
    { href: "/concorrencia", label: "Concorrência", roles: [...COMMERCIAL, "media"] },
    { href: "/licitacoes", label: "Compras públicas", roles: COMMERCIAL },
  ] },
  { label: "Comercial", items: [
    { href: "/hoje", label: "Central comercial", roles: COMMERCIAL },
    { href: "/vendas", label: "Fila de contato", roles: COMMERCIAL },
    { href: "/funil", label: "Funil", roles: COMMERCIAL },
    { href: "/empresas", label: "Empresas e contatos", roles: COMMERCIAL },
    { href: "/cadencias", label: "Cadências", roles: COMMERCIAL },
    { href: "/atendimento", label: "Atendimento", roles: COMMERCIAL },
    { href: "/reunioes", label: "Reuniões", roles: COMMERCIAL },
    { href: "/whatsapp", label: "WhatsApp", roles: COMMERCIAL },
    { href: "/cotacoes", label: "Cotações e propostas", roles: [...COMMERCIAL, "finance"] },
    { href: "/parceiros", label: "Parcerias", roles: COMMERCIAL },
  ] },
  { label: "Marketing", items: [
    { href: "/marketing", label: "Canais e atribuição", roles: ["owner", "commercial_manager", "media"] },
    { href: "/anuncios", label: "Anúncios", roles: ["owner", "commercial_manager", "media"] },
    { href: "/estudio", label: "Estúdio criativo", roles: ["owner", "commercial_manager", "media", "sales"] },
    { href: "/site", label: "Sites e páginas", roles: ["owner", "commercial_manager", "media"] },
  ] },
  { label: "Operação", items: [
    { href: "/catalogo", label: "Catálogo", roles: [...COMMERCIAL, "media"] },
    { href: "/kits", label: "Kits", roles: [...COMMERCIAL, "media"] },
    { href: "/artes", label: "Artes", roles: [...COMMERCIAL, "production"] },
    { href: "/producao", label: "Produção", roles: ["owner", "commercial_manager", "sales", "production", "finance", "partner"] },
    { href: "/carteira", label: "Carteira e pós-venda", roles: COMMERCIAL },
    { href: "/reativacao", label: "Reativação", roles: COMMERCIAL },
  ] },
  { label: "Administração", items: [
    { href: "/agentes", label: "Agentes de IA", roles: COMMERCIAL },
    { href: "/skills", label: "Skills comerciais", roles: COMMERCIAL },
    { href: "/processos", label: "Processos", roles: COMMERCIAL },
    { href: "/resultados", label: "Resultados", roles: ["owner", "commercial_manager"] },
    { href: "/relatorios", label: "Relatórios", roles: ["owner", "commercial_manager", "finance", "media"] },
    { href: "/configuracoes", label: "Equipe e configurações", roles: ["owner", "commercial_manager"] },
  ] },
];
export const NAV = NAV_GROUPS.flatMap((g) => g.items);
