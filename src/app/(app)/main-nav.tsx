"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { IconFunnel, IconHome, IconMore, IconPhone, NAV_ICON } from "@/components/icons";

type Item = { href: string; label: string };
type Group = { label: string; items: Item[] };

const MOBILE_SHORTCUTS: Item[] = [
  { href: "/leads", label: "Leads" },
  { href: "/vendas", label: "Fila" },
  { href: "/funil", label: "Funil" },
  { href: "/whatsapp", label: "WhatsApp" },
];
const MOBILE_ICON = { "/leads": IconHome, "/vendas": IconPhone, "/funil": IconFunnel, "/whatsapp": NAV_ICON["/whatsapp"] };

/** No desktop é a sidebar agrupada; no celular, barra inferior fixa + "Mais" com os 6 grupos. */
export function MainNav({ groups, signOutAction, workspaceName, roleLabel }: { groups: Group[]; signOutAction: () => void; workspaceName: string; roleLabel: string }) {
  const pathname = usePathname();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState({ pathname, open: false });
  // O layout persiste entre telas: trocar de rota (inclusive voltar) fecha o menu.
  if (menu.pathname !== pathname) setMenu({ pathname, open: false });
  const setOpen = (open: boolean) => setMenu({ pathname, open });
  const current = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  // Entre "/anuncios" e "/anuncios/metricas" vale o endereço mais específico.
  const active = groups.flatMap((g) => g.items.map((n) => n.href)).filter(current).sort((a, b) => b.length - a.length)[0];

  return (
    <>
      {/* Desktop: sidebar agrupada, sempre visível — única massa escura (Verde Cofre). */}
      <nav aria-label="Principal" className="mt-4 hidden flex-col gap-1 md:flex">
        {groups.map((g) => (
          <div key={g.label} role="group" aria-label={g.label} className="mb-2 flex flex-col gap-1">
            <p aria-hidden="true" className="px-3 pt-2 text-[10.5px] font-bold uppercase tracking-wider text-gold/85">{g.label}</p>
            {g.items.map((n) => {
              const Icon = NAV_ICON[n.href];
              const isActive = n.href === active;
              return (
                <Link key={n.href} href={n.href} aria-current={isActive ? "page" : undefined}
                  className={`flex items-center gap-2.5 whitespace-nowrap rounded-control px-3 py-2 text-sm font-medium ${isActive ? "bg-gold/[.18] text-gold shadow-[inset_2.5px_0_0_var(--color-gold)]" : "text-gelo/85 hover:bg-gelo/10 hover:text-white"}`}>
                  {Icon && <Icon className={isActive ? "text-gold" : "text-gelo/60"} />}
                  {n.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Mobile: barra inferior fixa com 5 atalhos fixos, "Mais" abre os grupos completos. */}
      <nav aria-label="Principal" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-surface/95 px-1 py-1.5 backdrop-blur md:hidden"
        style={{ paddingBottom: "calc(.375rem + env(safe-area-inset-bottom))" }}>
        {MOBILE_SHORTCUTS.map((n) => {
          const Icon = MOBILE_ICON[n.href as keyof typeof MOBILE_ICON];
          const isActive = n.href === active;
          return (
            <Link key={n.href} href={n.href} aria-current={isActive ? "page" : undefined}
              className={`relative flex flex-col items-center gap-0.5 rounded-control px-1 py-1.5 text-[11px] font-semibold ${isActive ? "text-cofre" : "text-muted"}`}>
              {isActive && <span aria-hidden="true" className="absolute -top-1.5 h-[3px] w-6 rounded-full bg-gold" />}
              <Icon className={isActive ? "text-gold-deep" : undefined} />
              {n.label}
            </Link>
          );
        })}
        <button ref={button} type="button" aria-expanded={menu.open} aria-controls="menu-mais"
          onClick={() => setOpen(!menu.open)} className="flex flex-col items-center gap-0.5 rounded-control px-1 py-1.5 text-[11px] font-semibold text-muted">
          <IconMore />
          Mais
        </button>
      </nav>

      {menu.open && (
        <div id="menu-mais" role="dialog" aria-modal="true" aria-label="Mais telas" className="fixed inset-0 z-50 flex items-end bg-ink/30 md:hidden"
          onClick={() => setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } }}>
          <div className="max-h-[75vh] w-full overflow-y-auto rounded-t-card border-t border-line bg-surface p-4 pb-8" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setOpen(false)} className="mb-3 ml-auto block text-sm font-semibold text-ink2">Fechar</button>
            {/* Trocar de empresa só aparece aqui no celular — no desktop é o cartão no topo da sidebar. */}
            <Link href="/operacoes" onClick={() => setOpen(false)}
              className="mb-3 flex w-full items-center gap-2 rounded-control border border-line bg-surface2 px-3 py-2.5 text-left text-sm hover:border-line2">
              <span className="leading-tight">
                <b className="block text-[13.5px] font-semibold text-ink">{workspaceName}</b>
                <span className="text-xs text-muted">{roleLabel} · trocar empresa</span>
              </span>
            </Link>
            {groups.map((g) => (
              <div key={g.label} className="mb-3">
                <p className="px-1 pb-1 text-[10.5px] font-bold uppercase tracking-wider text-gold-deep">{g.label}</p>
                {g.items.map((n) => {
                  const Icon = NAV_ICON[n.href];
                  const isActive = n.href === active;
                  return (
                    <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={isActive ? "page" : undefined}
                      className={`flex items-center gap-2.5 rounded-control px-3 py-2.5 text-sm font-medium ${isActive ? "bg-gold-soft text-cofre shadow-[inset_2.5px_0_0_var(--color-gold)]" : "text-ink2 hover:bg-bg2 hover:text-cofre"}`}>
                      {Icon && <Icon className={isActive ? "text-gold-deep" : "text-faint"} />}
                      {n.label}
                    </Link>
                  );
                })}
              </div>
            ))}
            <form action={signOutAction} className="border-t border-line pt-3">
              <button type="submit" className="w-full rounded-control px-3 py-2.5 text-left text-sm font-medium text-ink2 hover:bg-bg2">Sair</button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
