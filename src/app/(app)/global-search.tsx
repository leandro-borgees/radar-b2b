"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { IconSearch, NAV_ICON } from "@/components/icons";

type Entry = { href: string; label: string; group: string };

/**
 * Busca global (Ctrl+K): encontra qualquer tela pelo nome, agrupada como a sidebar e com
 * ícone. Enter nunca dispara ação destrutiva — a lista é só de navegação (rotas), nunca
 * ações, então Enter apenas navega. Sem mostrar o caminho (`/rota`) na tela — jargão.
 */
export function GlobalSearch({ entries }: { entries: Entry[] }) {
  const router = useRouter();
  const [state, setState] = useState({ open: false, query: "", index: 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const { open, query, index } = state;
  const setOpen = (next: boolean) => setState(next ? { open: true, query: "", index: 0 } : { ...state, open: false });
  const setQuery = (q: string) => setState({ ...state, query: q, index: 0 });
  const setIndex = (i: number) => setState({ ...state, index: i });

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Foca o campo só quando o diálogo acabou de abrir — efeito de DOM, sem setState.
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const results = query.trim()
    ? entries.filter((e) => e.label.toLowerCase().includes(query.toLowerCase())).slice(0, 8)
    : entries.slice(0, 8);
  const grouped = useMemo(() => {
    const byGroup = new Map<string, Entry[]>();
    for (const r of results) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r]);
    return [...byGroup.entries()];
  }, [results]);

  function go(href: string) {
    setOpen(false);
    router.push(href);
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-2 text-left text-sm text-muted shadow-card hover:border-gold-line md:max-w-[520px]">
        <IconSearch />
        <span className="flex-1 truncate">
          <span className="hidden sm:inline">Buscar tela, empresa, cotação…</span>
          <span className="sm:hidden">Buscar</span>
        </span>
        <kbd className="hidden rounded-control border border-line bg-bg2 px-1.5 py-0.5 text-[11px] text-ink2 sm:inline">Ctrl K</kbd>
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label="Buscar" className="fixed inset-0 z-50 flex items-start justify-center bg-cofre/30 p-4 pt-[12vh]"
          onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg rounded-card border border-line bg-surface shadow-card-lg" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 border-b border-line p-3">
              <IconSearch />
              <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setIndex(Math.min(index + 1, results.length - 1)); }
                  if (e.key === "ArrowUp") { e.preventDefault(); setIndex(Math.max(index - 1, 0)); }
                  if (e.key === "Enter" && results[index]) { e.preventDefault(); go(results[index].href); }
                }}
                placeholder="Filtrar telas…" className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-faint" />
            </div>
            <ul className="max-h-80 overflow-y-auto p-2">
              {results.length === 0 && <li className="p-3 text-sm text-muted">Nada encontrado.</li>}
              {grouped.map(([group, items]) => (
                <li key={group}>
                  <p aria-hidden="true" className="px-3 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-wider text-muted">{group}</p>
                  <ul>
                    {items.map((r) => {
                      const i = results.indexOf(r);
                      const Icon = NAV_ICON[r.href];
                      return (
                        <li key={r.href}>
                          <button type="button" onClick={() => go(r.href)}
                            className={`flex w-full items-center gap-2.5 rounded-control px-3 py-2 text-left text-sm ${i === index ? "bg-gold-soft text-cofre" : "text-ink2 hover:bg-bg2"}`}>
                            {Icon && <Icon className={i === index ? "text-gold-deep" : "text-faint"} />}
                            {r.label}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
