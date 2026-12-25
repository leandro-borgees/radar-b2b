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

export const NAV: { href: string; label: string; roles: Role[] }[] = [
  { href: "/inicio", label: "Visão geral", roles: [...ROLES] },
  { href: "/vendas", label: "Fila de contato", roles: COMMERCIAL },
  { href: "/hoje", label: "Oportunidades de hoje", roles: COMMERCIAL },
  { href: "/radar", label: "Radar de eventos", roles: COMMERCIAL },
  { href: "/sinais", label: "Sinais", roles: COMMERCIAL },
  { href: "/empresas/localizar", label: "Localizar empresas", roles: COMMERCIAL },
  { href: "/empresas", label: "Empresas e contatos", roles: COMMERCIAL },
  { href: "/funil", label: "Funil", roles: COMMERCIAL },
  { href: "/whatsapp", label: "WhatsApp", roles: COMMERCIAL },
  { href: "/catalogo", label: "Catálogo", roles: [...COMMERCIAL, "media"] },
  { href: "/site", label: "Sites e páginas", roles: ["owner", "commercial_manager", "media"] },
  { href: "/anuncios", label: "Anúncios", roles: ["owner", "commercial_manager", "media"] },
  { href: "/cotacoes", label: "Cotações e propostas", roles: [...COMMERCIAL, "finance"] },
  { href: "/artes", label: "Artes", roles: [...COMMERCIAL, "production"] },
  { href: "/producao", label: "Produção", roles: ["owner", "commercial_manager", "sales", "production", "finance", "partner"] },
  { href: "/reativacao", label: "Reativação", roles: COMMERCIAL },
  { href: "/relatorios", label: "Relatórios", roles: ["owner", "commercial_manager", "finance", "media"] },
  { href: "/configuracoes", label: "Equipe e configurações", roles: ["owner", "commercial_manager"] },
];
