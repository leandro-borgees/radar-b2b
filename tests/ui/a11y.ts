/**
 * Auditoria de acessibilidade (axe-core + checagens de teclado) e dos links origem → venda, sobre o
 * mesmo navegador do crawl. Uso (depois de `npm run build`):
 *   bash -c ". tests/ui/env.sh && UI_ONLY=/inicio UI_PHASES=cheia UI_SCRIPT=tests/ui/a11y.ts npx tsx tests/ui/crawl.ts"
 * A11Y_ONLY=/rota,/rota limita as telas.
 */
import { readFileSync } from "node:fs";
import { TOKENS } from "./seed";

const ROUTES = [
  "/operacoes", "/inicio", "/hoje", "/agentes", "/agentes/{task}", "/anuncios", "/anuncios/conexoes", "/anuncios/metricas",
  "/artes", "/artes/{quote}", "/assistente",
  "/cadencias", "/carteira", "/catalogo", "/catalogo/pendencias", "/catalogo/{product}",
  "/configuracoes", "/configuracoes/auditoria", "/configuracoes/carteira",
  "/configuracoes/conexoes", "/configuracoes/provedores", "/configuracoes/equipe", "/configuracoes/etapas", "/configuracoes/operacao", "/configuracoes/radar", "/configuracoes/tarefas",
  "/configuracoes/email", "/configuracoes/saude", "/configuracoes/privacidade", "/configuracoes/privacidade/{contact}", "/cotacoes",
  "/cotacoes/financeiro", "/cotacoes/gerar", "/cotacoes/pedido/{request}", "/cotacoes/{quote}", "/empresas", "/empresas/contatos",
  "/empresas/contatos/{contact}", "/empresas/localizar", "/empresas/qualidade", "/empresas/{company}",
  "/funil", "/funil/triagem", "/funil/{opp}", "/kits", "/marketing", "/marketing/canais",
  "/marketing/contato", "/producao", "/producao/{order}", "/radar", "/radar/eventos/{event}", "/radar/fontes",
  "/radar/fontes/{source}", "/radar/importar", "/radar/pesquisa", "/radar/revisoes", "/relatorios",
  "/sinais", "/sinais/fontes", "/sinais/pesquisas",
  "/vendas", "/whatsapp", "/whatsapp/automacoes", "/whatsapp/conexao", "/whatsapp/modelos", "/whatsapp/{conv}",
  "/convite/{invite}",
  "/sem-acesso", "/login", "/senha", "/senha/nova",
  "/anuncios/funil", "/empresas/{company}/memoria", "/kits/configurar", "/marketing/materiais",
];
/** Telas de detalhe cujos links mostram o caminho origem → venda. */
const CHAIN = new Set(["/sinais", "/radar/eventos/{event}", "/empresas/{company}", "/empresas/contatos/{contact}", "/funil/{opp}",
  "/cotacoes/{quote}", "/producao/{order}", "/whatsapp/{conv}", "/artes/{quote}"]);

/* eslint-disable @typescript-eslint/no-explicit-any -- contexto do crawl */
export default async function audit({ fake, go, js, size, cdp, report, fail, APP }: any) {
  const axe = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
  const ids: Record<string, string> = { ...fake.ids, invite: TOKENS.invite,
    request: (await fake.pg.query("select id from quote_requests")).rows[0].id };
  await cdp("Network.setCookie", { name: "ws", value: fake.full, url: APP });
  const only = process.env.A11Y_ONLY?.split(",");
  const found = new Map<string, { nodes: number; pages: Set<string>; sample: string }>();
  const add = (rule: string, page: string, nodes: number, sample: string) => {
    const hit = found.get(rule) ?? { nodes: 0, pages: new Set<string>(), sample };
    hit.nodes += nodes; hit.pages.add(page); found.set(rule, hit);
  };
  let opened = 0;
  for (const label of ROUTES.filter((r) => !only || only.includes(r))) {
    const url = label.replace(/\{(\w+)\}/g, (_, k) => ids[k]);
    for (const mobile of [false, true]) {
      const where = `${label}@${mobile ? 375 : 1280}`;
      await size(mobile);
      await go(url);
      opened++;
      await js(axe);
      const violations = await js(`axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice'], resultTypes: ['violations'] })
        .then((r) => r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0].html.slice(0, 160) })))`);
      for (const v of violations) add(`${v.impact} ${v.id}`, where, v.n, v.sample);
      const wide = await js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
      if (wide > 1) add("layout rolagem-horizontal", where, 1, `+${wide}px`);
      const status = await js(`/Não foi possível carregar|Application error|Internal Server Error|Algo deu errado/.test(document.body.innerText)`);
      if (status) add("tela de erro", where, 1, url);
      // Teclado: os primeiros passos do Tab precisam mostrar onde está o foco.
      for (let i = 0; i < 12; i++) {
        for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        const hidden = await js(`(() => { const e = document.activeElement; if (!e || e === document.body) return null;
          const s = getComputedStyle(e), r = e.getBoundingClientRect();
          const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none';
          return ring && r.width > 0 && r.height > 0 ? null : e.outerHTML.slice(0, 140); })()`);
        if (hidden) add("teclado foco-invisivel", where, 1, hidden);
      }
      if (CHAIN.has(label) && !mobile) {
        const links = await js(`[...new Set([...document.querySelectorAll('main a[href^="/"]')].map((a) => a.getAttribute('href').split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')))]`);
        report.push(`links ${label}: ${links.join(" ")}`);
      }
    }
  }
  report.push(`\nauditoria: ${opened} aberturas, ${found.size} regra(s) com violação`);
  for (const [rule, v] of [...found].sort((a, b) => b[1].nodes - a[1].nodes)) {
    report.push(`- ${rule}: ${v.nodes} elemento(s) em ${v.pages.size} tela(s): ${[...v.pages].slice(0, 6).join(", ")}\n    ${v.sample}`);
    // Reprovam: axe sério ou crítico, tela de erro, rolagem horizontal e foco invisível. O resto só aparece no relatório.
    if (!/^(minor|moderate) /.test(rule)) fail(`acessibilidade ${rule} em ${[...v.pages].slice(0, 6).join(", ")}`);
  }
}
