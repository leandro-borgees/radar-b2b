"use client";
import { useState } from "react";
import { inputCls } from "./ui";

type Option = { value: string; label: string };

/** Combobox com busca para listas longas (~12+ opções) — evita rolar um <select> nativo gigante. */
export function SearchableSelect({ name, options, defaultValue, placeholder, ariaLabel, allLabel = "Todos" }: {
  name: string; options: Option[]; defaultValue?: string; placeholder: string; ariaLabel: string; allLabel?: string;
}) {
  const [value, setValue] = useState(defaultValue ?? "");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.value === value);
  const results = (query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options
  ).slice(0, 40);

  return (
    <div className="relative">
      <input type="hidden" name={name} value={value} />
      <input
        className={inputCls}
        value={open ? query : selected?.label ?? ""}
        onFocus={() => { setOpen(true); setQuery(""); }}
        onChange={(e) => setQuery(e.target.value)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoComplete="off"
      />
      {open && (
        <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-control border border-line bg-surface shadow-card-lg">
          <li>
            <button type="button" className="block w-full px-3 py-2 text-left text-sm text-muted hover:bg-bg2"
              onMouseDown={() => { setValue(""); setQuery(""); setOpen(false); }}>{allLabel}</button>
          </li>
          {results.map((o) => (
            <li key={o.value}>
              <button type="button" className="block w-full px-3 py-2 text-left text-sm text-ink hover:bg-gold-soft"
                onMouseDown={() => { setValue(o.value); setQuery(""); setOpen(false); }}>{o.label}</button>
            </li>
          ))}
          {!results.length && <li className="px-3 py-2 text-sm text-muted">Nada encontrado</li>}
        </ul>
      )}
    </div>
  );
}
