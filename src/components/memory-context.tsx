import Link from "next/link";
import { date } from "@/lib/format";
import { KINDS } from "@/modules/companies/memory";
import type { CompanyContext } from "@/modules/companies/memory-context";

/** Lista interna de fatos da empresa. O texto é dado registrado, exibido como texto puro. Vazio não mostra nada. */
export function MemoryContext({ memory }: { memory: CompanyContext | undefined }) {
  if (!memory?.facts.length) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-stone-600">Contexto interno para a equipe: não é preço, prazo nem promessa, e não vai para o cliente.</p>
      <ul className="space-y-1">
        {memory.facts.map((f) => (
          <li key={f.id} className="break-words">
            <strong>{f.kind}{f.kind === KINDS.inference && " (não confirmada)"}</strong> · {f.key}: {f.value}
            <span className="block text-xs text-stone-600">{f.dateOf === "evento" ? "evento em" : "atualizado em"} {date(f.date)} · confiança {f.confidence} · fonte: {f.source}</span>
          </li>
        ))}
      </ul>
      <Link className="underline" href={`/empresas/${memory.companyId}/memoria`}>Ver o dossiê e as fontes</Link>
    </div>
  );
}
