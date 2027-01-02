import Link from "next/link";

export const inputCls = "w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink";
/** Ação Ouro: nunca texto branco sobre Ouro (reprova contraste) — sempre texto Cofre. */
export const buttonCls = "inline-flex items-center justify-center gap-2 rounded-full bg-gold px-4 py-2 text-sm font-semibold text-cofre shadow-gold hover:bg-gold-hover disabled:opacity-45 disabled:shadow-none";
export const ghostCls = "inline-flex items-center justify-center gap-2 rounded-full border border-line2 bg-surface px-3 py-2 text-sm text-ink2 hover:border-gold-line hover:text-ink";
export const dangerGhostCls = "inline-flex items-center justify-center gap-2 rounded-full px-3 py-2 text-sm text-red hover:bg-red-soft";

export function PageHeader({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[27px] font-bold tracking-tight text-ink">{title}</h1>
        {hint && <p className="mt-1 max-w-xl text-muted">{hint}</p>}
      </div>
      {children && <div className="ml-auto flex flex-wrap gap-2">{children}</div>}
    </header>
  );
}

export function Card({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface p-5 shadow-card">
      {title && <h2 className="mb-3 text-[16.5px] font-bold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-sm"><span className="mb-1.5 block font-semibold text-ink">{label}</span>{children}</label>;
}

export function Table({ head, label, children }: { head: string[]; label?: string; children: React.ReactNode }) {
  // Rolagem lateral no celular: a região precisa ser alcançável pelo teclado.
  return (
    <div tabIndex={0} role="group" aria-label={label ?? `Tabela: ${head.filter(Boolean).slice(0, 3).join(", ")}`}
      className="scroll-shadow-x relative overflow-x-auto rounded-card border border-line shadow-card">
      <table className="w-full min-w-[640px] text-left text-sm [&_td]:border-t [&_td]:border-line [&_td]:px-4 [&_td]:py-3 [&_th]:bg-surface2 [&_th]:px-4 [&_th]:py-3">
        <thead><tr>{head.map((h) => (
          <th key={h} scope="col" className="text-xs font-bold uppercase tracking-wide text-muted">{h || <span className="sr-only">Ações</span>}</th>
        ))}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Vazio sempre com próximo passo — nunca só "não há nada aqui". */
export const EmptyState = ({ children }: { children: React.ReactNode }) =>
  <div className="rounded-card border border-dashed border-line2 p-9 text-center text-sm text-muted">{children}</div>;

/** @deprecated use EmptyState — mantido para não quebrar telas ainda não migradas neste lote. */
export const Empty = EmptyState;

export const Badge = ({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "good" | "warn" | "bad" | "info" }) => {
  const toneCls = {
    neutral: "bg-bg2 text-ink2", good: "bg-green-soft text-green-ink", warn: "bg-amber-soft text-amber-ink",
    bad: "bg-red-soft text-red", info: "bg-blue-soft text-blue",
  }[tone];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${toneCls}`}>{children}</span>;
};
/** Mesmo componente — nome mais claro para o uso em estado/permissão (sempre com texto, nunca só cor). */
export const StatusBadge = Badge;

export function Flash({ params }: { params: { ok?: string; erro?: string } }) {
  if (params.erro) return <p role="alert" className="mb-4 rounded-control bg-red-soft p-3 text-sm text-red">{params.erro}</p>;
  if (params.ok) return <p role="status" className="mb-4 rounded-control bg-green-soft p-3 text-sm text-green-ink">{params.ok}</p>;
  return null;
}

export function Pagination({ page, hasNext, base }: { page: number; hasNext: boolean; base: string }) {
  const href = (p: number) => `${base}${base.includes("?") ? "&" : "?"}p=${p}`;
  return (
    <nav aria-label="Paginação" className="mt-3 flex gap-2">
      {page > 1 && <Link className={ghostCls} href={href(page - 1)}>Anterior</Link>}
      {hasNext && <Link className={ghostCls} href={href(page + 1)}>Próxima</Link>}
    </nav>
  );
}

/** Indicador (KPI): número grande só aqui, nunca espalhado pela tela. */
export function IndicatorCard({ label, value, hint, icon }: { label: string; value: React.ReactNode; hint?: string; icon?: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-card border border-line bg-surface p-4 pl-[18px] shadow-card">
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3.5px] bg-gold" />
      <p className="flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wide text-muted">{icon}{label}</p>
      <p className="num my-0.5 text-[29px] font-extrabold leading-tight tracking-tight text-ink">{value}</p>
      {hint && <p className="text-[12.5px] text-muted">{hint}</p>}
    </div>
  );
}

/** Faixa de destaque Cofre — no máximo uma por tela (início, hoje, catálogo e relatórios). */
export function NextStepBanner({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-card bg-cofre-deep p-5 text-gelo sm:flex-row sm:items-center">
      <div className="flex-1">{children}</div>
      {action}
    </div>
  );
}

/** Esqueleto de carregamento — nunca só o texto "Carregando…" (regra de acessibilidade do redesenho). */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Carregando" className="animate-pulse space-y-3">
      <div className="h-7 w-48 rounded-control bg-bg2" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-20 rounded-card bg-bg2" />)}
      </div>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="h-14 rounded-card bg-bg2" />)}
    </div>
  );
}
