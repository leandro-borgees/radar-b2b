"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { ghostCls } from "@/components/ui";

type Group = { label: string; items: { href: string; label: string }[] };

/** No desktop é a coluna de sempre; no celular, um botão abre os grupos. */
export function MainNav({ groups }: { groups: Group[] }) {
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
    <div className="mt-4" onKeyDown={(e) => {
      if (e.key !== "Escape" || !menu.open) return;
      setOpen(false);
      button.current?.focus();
    }}>
      <button ref={button} type="button" className={`${ghostCls} w-full md:hidden`} aria-expanded={menu.open}
        aria-controls="menu-principal" onClick={() => setOpen(!menu.open)}>
        {menu.open ? "Fechar menu" : "Menu"}
      </button>
      <nav id="menu-principal" aria-label="Principal" className={`${menu.open ? "mt-2 flex" : "hidden"} flex-col gap-1 md:mt-0 md:flex`}>
        {groups.map((g) => (
          <div key={g.label} role="group" aria-label={g.label} className="mb-2 flex flex-col gap-1">
            <p aria-hidden="true" className="px-3 pt-1 text-xs font-medium uppercase tracking-wide text-stone-500">{g.label}</p>
            {g.items.map((n) => (
              <Link key={n.href} href={n.href} aria-current={n.href === active ? "page" : undefined} onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2.5 text-sm hover:bg-stone-100 max-md:aria-[current=page]:bg-stone-100 max-md:aria-[current=page]:font-medium md:whitespace-nowrap md:py-1.5">
                {n.label}
              </Link>
            ))}
          </div>
        ))}
      </nav>
    </div>
  );
}
