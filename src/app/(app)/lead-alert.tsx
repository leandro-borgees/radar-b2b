"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { leadAlert } from "./lead-alert-actions";

/** O layout não é refeito ao navegar: o aviso se atualiza a cada tela e a cada minuto. */
export function LeadAlert() {
  const path = usePathname();
  const [data, setData] = useState<Awaited<ReturnType<typeof leadAlert>>>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      leadAlert().then((d) => { if (alive) setData(d); }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => { alive = false; clearInterval(timer); };
  }, [path]);
  if (!data?.waiting) return null;
  return (
    <p role="status" className={"mb-4 rounded-md p-3 text-sm " + (data.overdue ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-900")}>
      {data.waiting} lead(s) novo(s) sem resposta{data.overdue ? `, ${data.overdue} fora do prazo de atendimento` : ""}.{" "}
      <Link className="font-medium underline" href="/atendimento">Atender</Link>
    </p>
  );
}
