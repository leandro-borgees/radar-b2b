import Link from "next/link";
import { Card, Empty, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { UNAVAILABLE } from "@/modules/marketing/brand";
import { feedbackReport } from "@/modules/reputation/report";
import { CATEGORIES, type Category } from "@/modules/reputation/rules";
import { publicTestimonials } from "@/modules/reputation/service";

// Mídia vê só agregados e o que foi liberado para uso público; por isso a leitura é do servidor, após o papel.
const ROLES = ["owner", "commercial_manager", "sales", "media"] as const;
const list = (items: { category: Category; count: number }[]) =>
  items.length ? items.map((c) => `${CATEGORIES[c.category]} (${c.count})`).join(", ") : "nenhum relato";

export default async function Report() {
  const { workspace, role } = await requireContext(ROLES);
  const since = new Date(Date.parse(`${today(workspace.timezone)}T12:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
  const db = adminClient();
  const report = await feedbackReport(db, workspace.id, since);
  const testimonials = report ? await publicTestimonials(db, workspace.id) : null;
  return (
    <>
      <PageHeader title="Relatório de feedback" hint="Últimos 12 meses. Categoria e sentimento são inferências.">
        {role !== "media" && <Link className={ghostCls} href="/carteira/feedback">Voltar</Link>}
      </PageHeader>
      {!report ? <p role="alert" className="text-sm">{UNAVAILABLE}</p> : !report.total ? <Empty>Nenhum feedback no período.</Empty> : (
        <div className="grid grid-cols-1 gap-4">
          <Card title="Por produto">
            <Table head={["Produto", "Relatos", "Nota média", "Positivo / negativo / misto", "Assuntos"]}>
              {report.products.map((p) => (
                <tr key={p.productId ?? "sem"}>
                  <td>{p.product}</td><td>{p.total}</td>
                  <td>{p.average === null ? "sem nota" : `${p.average.toLocaleString("pt-BR")} (${p.rated} com nota)`}</td>
                  <td>{p.sentiment.positive} / {p.sentiment.negative} / {p.sentiment.mixed}</td>
                  <td>{list(p.categories)}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Para o marketing">
            <p className="text-sm">Relatos positivos: {list(report.marketing.strengths)}.</p>
            <p className="text-sm">Reclamações (negativos ou mistos): {list(report.marketing.complaints)}.</p>
            <p className="mt-3 text-sm font-medium">Depoimentos com consentimento</p>
            {testimonials?.length ? (
              <ul className="list-disc pl-5 text-sm">{testimonials.map((t) => <li key={t.id}>“{t.quote}” {t.name && `· ${t.name}`}</li>)}</ul>
            ) : <p className="text-sm">{testimonials ? "Nenhum liberado." : "Indisponível: aplique a migração 0057."}</p>}
          </Card>
        </div>
      )}
    </>
  );
}
