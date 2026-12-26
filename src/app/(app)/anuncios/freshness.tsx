import { Badge } from "@/components/ui";
import type { Freshness as Row } from "@/modules/ads/freshness";
import { CHANNEL } from "./labels";

const day = (d: string) => d.slice(0, 10).split("-").reverse().join("/");

export function Freshness({ rows, timeZone }: { rows: Row[]; timeZone: string }) {
  if (!rows.length) return <p className="mb-3 text-sm text-stone-600">Nenhuma métrica real importada ainda.</p>;
  return (
    <ul className="mb-3 space-y-1 text-sm text-stone-600">
      {rows.map((r) => (
        <li key={r.channel + r.source}>
          {CHANNEL[r.channel]} ({r.source === "api" ? "API" : "arquivo"}): métricas até {day(r.day)}
          {r.importedAt ? `, importadas em ${new Date(r.importedAt).toLocaleString("pt-BR", { timeZone })}` : ""}{" "}
          <Badge tone={r.stale ? "warn" : "good"}>{r.stale ? "atrasadas" : "em dia"}</Badge>
        </li>
      ))}
    </ul>
  );
}
