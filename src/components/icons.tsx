/**
 * Ícones de traço do redesenho visual (LOTE 1), extraídos do sprite dos mockups.
 * Sempre `aria-hidden`: o rótulo de texto ao lado é o que a leitura de tela usa.
 */
type IconProps = { className?: string };
const base = "h-[18px] w-[18px] shrink-0 stroke-current fill-none stroke-[1.8] [stroke-linecap:round] [stroke-linejoin:round]";

function Icon({ className, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`${base} ${className ?? ""}`}>
      {children}
    </svg>
  );
}

export const IconHome = (p: IconProps) => <Icon {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></Icon>;
export const IconSpark = (p: IconProps) => <Icon {...p}><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z" /></Icon>;
export const IconRadar = (p: IconProps) => <Icon {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" fill="currentColor" /><path d="M12 12 18 6" /></Icon>;
export const IconSignal = (p: IconProps) => <Icon {...p}><path d="M4 20v-6M9.3 20V9M14.6 20v-9M20 20V4" /></Icon>;
export const IconSearch = (p: IconProps) => <Icon {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></Icon>;
export const IconToday = (p: IconProps) => <Icon {...p}><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M3 10h18M8 3v4M16 3v4" /><path d="m9 16 2 2 4-4" /></Icon>;
export const IconPhone = (p: IconProps) => <Icon {...p}><path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" /></Icon>;
export const IconFunnel = (p: IconProps) => <Icon {...p}><path d="M4 5h16l-6.5 7.5V19l-3 2v-8.5z" /></Icon>;
export const IconBuilding = (p: IconProps) => <Icon {...p}><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h2M13 8h2M9 12h2M13 12h2M10 21v-3h4v3" /></Icon>;
export const IconRepeat = (p: IconProps) => <Icon {...p}><path d="m17 2 3 3-3 3" /><path d="M3 11v-1a3 3 0 0 1 3-3h14M7 22l-3-3 3-3" /><path d="M21 13v1a3 3 0 0 1-3 3H4" /></Icon>;
export const IconChat = (p: IconProps) => <Icon {...p}><path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z" /><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" /></Icon>;
export const IconQuote = (p: IconProps) => <Icon {...p}><path d="M6 2h9l5 5v15H6z" /><path d="M14 2v6h6M9 13h6M9 17h4" /></Icon>;
export const IconMegaphone = (p: IconProps) => <Icon {...p}><path d="m3 11 14-5v12L3 13z" /><path d="M7 13v6a2 2 0 0 0 4 0v-5" /></Icon>;
export const IconAds = (p: IconProps) => <Icon {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /></Icon>;
export const IconBox = (p: IconProps) => <Icon {...p}><path d="M12 2 3 7v10l9 5 9-5V7z" /><path d="m3 7 9 5 9-5M12 12v10" /></Icon>;
export const IconKit = (p: IconProps) => <Icon {...p}><rect x="3" y="8" width="18" height="13" rx="2" /><path d="M12 8v13M3 12h18" /></Icon>;
export const IconArt = (p: IconProps) => <Icon {...p}><circle cx="12" cy="12" r="9" /><circle cx="8.5" cy="10" r="1" fill="currentColor" /><circle cx="12" cy="7.5" r="1" fill="currentColor" /><circle cx="15.5" cy="10" r="1" fill="currentColor" /><path d="M12 21c4 0 9-2.5 9-7" /></Icon>;
export const IconFactory = (p: IconProps) => <Icon {...p}><path d="M3 21V10l6 4v-4l6 4V5h4v16z" /><path d="M7 17h2M12 17h2M17 17h1" /></Icon>;
export const IconMore = (p: IconProps) => <Icon {...p}><circle cx="5" cy="12" r="1.5" fill="currentColor" /><circle cx="12" cy="12" r="1.5" fill="currentColor" /><circle cx="19" cy="12" r="1.5" fill="currentColor" /></Icon>;
export const IconBell = (p: IconProps) => <Icon {...p}><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6" /><path d="M10 19a2 2 0 0 0 4 0" /></Icon>;
export const IconChevronDown = (p: IconProps) => <Icon {...p}><path d="m6 9 6 6 6-6" /></Icon>;
export const IconCheck = (p: IconProps) => <Icon {...p}><path d="m5 13 4 4L19 7" /></Icon>;
export const IconAlert = (p: IconProps) => <Icon {...p}><path d="M12 9v4" /><path d="M10.3 3.9 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 16.5h.01" /></Icon>;
export const IconPlug = (p: IconProps) => <Icon {...p}><path d="M9 2v4M15 2v4" /><path d="M7 7h10v3a5 5 0 0 1-10 0z" /><path d="M12 15v4" /><path d="M8 22h8" /></Icon>;

export const NAV_ICON: Record<string, (p: IconProps) => React.ReactNode> = {
  "/inicio": IconHome,
  "/leads": IconHome,
  "/assistente": IconSpark,
  "/radar": IconRadar,
  "/sinais": IconSignal,
  "/empresas/localizar": IconSearch,
  "/empresas/prospectar": IconRadar,
  "/hoje": IconToday,
  "/vendas": IconPhone,
  "/funil": IconFunnel,
  "/empresas": IconBuilding,
  "/cadencias": IconRepeat,
  "/whatsapp": IconChat,
  "/cotacoes": IconQuote,
  "/marketing": IconMegaphone,
  "/anuncios": IconAds,
  "/catalogo": IconBox,
  "/kits": IconKit,
  "/artes": IconArt,
  "/producao": IconFactory,
  "/carteira": IconRepeat,
  "/agentes": IconSpark,
  "/relatorios": IconSignal,
  "/configuracoes": IconPlug,
};
