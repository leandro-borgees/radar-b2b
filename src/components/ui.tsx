import Link from "next/link";

export const inputCls = "w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900";
export const buttonCls = "inline-flex items-center justify-center rounded-md bg-emerald-800 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-900 disabled:opacity-50";
export const ghostCls = "inline-flex items-center justify-center rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-800 hover:bg-stone-50";

export function PageHeader({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">{title}</h1>{hint && <p className="text-sm text-stone-600">{hint}</p>}</div>
      {children}
    </header>
  );
}
export function Card({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-stone-200 bg-white p-4">
      {title && <h2 className="mb-3 font-medium">{title}</h2>}
      {children}
    </section>
  );
}
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-sm"><span className="mb-1 block text-stone-700">{label}</span>{children}</label>;
}
export function Table({ head, label, children }: { head: string[]; label?: string; children: React.ReactNode }) {
  // Rolagem lateral no celular: a região precisa ser alcançável pelo teclado.
  return (
    <div tabIndex={0} role="group" aria-label={label ?? `Tabela: ${head.filter(Boolean).slice(0, 3).join(", ")}`} className="relative overflow-x-auto rounded-lg border border-stone-200 bg-white">
      <table className="w-full text-left text-sm [&_td]:border-t [&_td]:border-stone-100 [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2">
        <thead><tr>{head.map((h) => <th key={h} scope="col" className="font-medium text-stone-600">{h || <span className="sr-only">Ações</span>}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export const Empty = ({ children }: { children: React.ReactNode }) =>
  <p className="rounded-lg border border-dashed border-stone-300 p-6 text-center text-sm text-stone-600">{children}</p>;
export const Badge = ({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "good" | "warn" | "bad" }) =>
  <span className={"rounded-full px-2 py-0.5 text-xs " + { neutral: "bg-stone-100 text-stone-700", good: "bg-emerald-100 text-emerald-900", warn: "bg-amber-100 text-amber-900", bad: "bg-red-100 text-red-900" }[tone]}>{children}</span>;

export function Flash({ params }: { params: { ok?: string; erro?: string } }) {
  if (params.erro) return <p role="alert" className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-900">{params.erro}</p>;
  if (params.ok) return <p role="status" className="mb-4 rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">{params.ok}</p>;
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
