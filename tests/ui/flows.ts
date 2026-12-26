/**
 * Formulários principais, caminho feliz e de erro, mais papéis. Roda dentro do crawl (UI_SCRIPT), por
 * último porque grava na base fictícia. Sozinho:
 *   bash -c ". tests/ui/env.sh && UI_ONLY=/inicio UI_PHASES=cheia UI_SCRIPT=tests/ui/flows.ts npx tsx tests/ui/crawl.ts"
 */
import { session, USER } from "./fake-supabase";
import { TOKENS } from "./seed";

/* eslint-disable @typescript-eslint/no-explicit-any -- contexto do crawl */
export default async function flows({ fake, go, js, size, cdp, report, fail, APP }: any) {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await cdp("Network.setCookie", { name: "ws", value: fake.full, url: APP });
  await size(false);
  let done = 0;

  /** Espera a condição (expressão JS); envio de formulário não recarrega a página. */
  async function expect(name: string, condition: string) {
    done++;
    for (let i = 0; i < 100; i++) {
      if (await js(`!!(${condition})`).catch(() => false)) return report.push(`fluxo ok: ${name}`);
      await sleep(100);
    }
    const seen = await js(`location.pathname + location.search + ' | ' + (document.querySelector('main [role=alert]')?.textContent ?? document.body.innerText.slice(0, 120))`).catch(() => "?");
    fail(`fluxo ${name} (tela: ${String(seen).slice(0, 200)})`);
  }
  /** Preenche e envia o formulário (pela validação do navegador, como um clique). */
  async function submit(name: string, form: string, values: Record<string, string>, button?: string) {
    const sent = await js(`(() => {
      const f = document.querySelector(${JSON.stringify(form)});
      if (!f) return 'formulário não encontrado';
      for (const [n, v] of Object.entries(${JSON.stringify(values)})) {
        const e = f.elements.namedItem(n);
        if (!e) return 'campo não encontrado: ' + n;
        e.value = v;
      }
      if (!f.checkValidity()) return 'inválido no navegador';
      f.requestSubmit(${button ? `f.querySelector(${JSON.stringify(button)})` : "undefined"});
      return 'ok';
    })()`);
    if (sent !== "ok") fail(`fluxo ${name}: ${sent}`);
  }
  // Há outros avisos na tela (lead sem resposta): procura em todos.
  const role_ = (name: string, text: string) => `[...document.querySelectorAll('[role=${name}]')].some((e) => e.textContent.includes(${JSON.stringify(text)}))`;
  const alert = (text: string) => role_("alert", text);
  const status = (text: string) => role_("status", text);
  const has = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  const count = async (sql: string) => (await fake.pg.query(sql)).rows.length as number;

  await go("/login");
  await submit("login errado", "main form", { email: USER.email, password: "senha-errada" });
  await expect("login com senha errada", alert("E-mail ou senha inválidos."));

  const company = "main form:has([name=aliases])";
  await go("/empresas");
  await submit("empresa inválida", company, { name: "[FICTÍCIO] Fluxo Ltda", state: "1" });
  await expect("empresa com UF inválida", alert("UF deve ter 2 letras."));
  await go("/empresas");
  await submit("empresa", company, { name: "[FICTÍCIO] Fluxo Ltda", state: "SP" });
  await expect("empresa cadastrada", status("Empresa cadastrada."));
  await go(await js("location.pathname"));
  await expect("empresa continua após recarregar", has("[FICTÍCIO] Fluxo Ltda"));

  const product = "main form:has([placeholder=Nome])";
  await go("/catalogo");
  await submit("produto inválido", product, { name: "!!!" });
  await expect("produto sem nome útil", alert("Informe o nome do produto."));
  await go("/catalogo");
  await submit("produto", product, { name: "Produto Fluxo" });
  await expect("produto criado abre o cadastro", `/^\\/catalogo\\/[0-9a-f-]{36}$/.test(location.pathname)`);

  const competitor = "main form:has([name=site_url])";
  await go("/concorrencia");
  await submit("concorrente", competitor, { name: "[FICTÍCIO] Concorrente Fluxo" });
  await expect("concorrente cadastrado", status("Concorrente cadastrado."));
  await go("/concorrencia");
  await submit("concorrente repetido", competitor, { name: "[FICTÍCIO] Concorrente Fluxo" });
  await expect("concorrente repetido é recusado", alert("já está cadastrado"));

  const email = "main form:has([name=start_hour])";
  await go("/configuracoes/email");
  await submit("e-mail inválido", email, { mode: "off", start_hour: "18", end_hour: "9" });
  await expect("janela de envio invertida", alert("O fim da janela de envio"));
  await go("/configuracoes/email");
  await submit("e-mail", email, { mode: "off", start_hour: "9", end_hour: "18" });
  await expect("e-mail salvo", `location.search.startsWith('?ok=')`);

  const quote = "form:has([name=idempotency_key])";
  const before = await count("select 1 from quote_requests");
  await go("/s/ficticia-cheia/cotar");
  await submit("pedido inválido", quote, { name: "Pessoa Fictícia", phone: "123" });
  await expect("cotação pública com telefone inválido", "document.querySelector('form [role=alert]')");
  await submit("pedido", quote, { name: "Pessoa Fictícia", phone: "11 90000-0000" });
  await expect("cotação pública devolve protocolo", status("protocolo"));
  done++;
  if (await count("select 1 from quote_requests") !== before + 1) fail("fluxo cotação pública: o pedido não foi gravado uma única vez");

  const proposal = `form[action="/api/public/proposal"]`;
  // A proposta da semente já está aprovada: publica uma versão 2 para responder.
  await fake.pg.query(`insert into quote_versions (workspace_id, quote_id, version, status, valid_until, items, freight_cents, total_cents, delivery_estimate, supply_confirmed, published_at)
    select workspace_id, quote_id, 2, 'draft', valid_until, items, freight_cents, total_cents, delivery_estimate, supply_confirmed, now() from quote_versions where version = 1`);
  // O aceite revalida a margem: a versão 2 precisa dos custos, como uma versão publicada de verdade.
  await fake.pg.query(`insert into quote_version_costs (workspace_id, quote_version_id, supply_cents, engraving_cents, margin_bps, min_margin_bps, lead_days)
    select c.workspace_id, n.id, c.supply_cents, c.engraving_cents, c.margin_bps, c.min_margin_bps, c.lead_days
    from quote_version_costs c, quote_versions n where n.version = 2`);
  await fake.pg.query("update quote_versions set status = 'published' where version = 2");
  await go(`/p/${TOKENS.proposal}`);
  await submit("revisão sem comentário", proposal, { name: "Pessoa Fictícia" }, "[value=changes_requested]");
  await expect("proposta: revisão exige comentário", alert("Descreva o ajuste desejado."));
  await go(`/p/${TOKENS.proposal}`);
  await submit("aprovação", proposal, { name: "Pessoa Fictícia" }, "[value=approved]");
  await expect("proposta aprovada", has("Proposta aprovada."));
  done++;
  if (await count("select 1 from quote_versions where version = 2 and status = 'approved'") !== 1) fail("fluxo proposta: a versão 2 não ficou aprovada no banco");

  await go("/configuracoes/provedores");
  await expect("configuração guiada lista os provedores sem valores", `document.querySelectorAll('main li section').length === 8
    && !document.body.innerText.includes('chave-de-servico-falsa')`);
  await expect("sem chave não há botão de teste", `![...document.querySelectorAll('button')].some((b) => b.textContent === 'Testar conexão')`);

  // Papéis: vendedor não abre a configuração nem a auditoria.
  const role = (value: string) => fake.pg.query("update memberships set role = $1 where user_id = $2 and workspace_id = $3", [value, USER.id, fake.full]);
  await role("sales");
  try {
    for (const path of ["/configuracoes/provedores", "/configuracoes/auditoria"]) {
      await go(path);
      await expect(`vendedor não abre ${path}`, has("This page could not be found"));
    }
  } finally {
    await role("owner");
  }
  // Radar 3.0: telas e arquivos novos negam quem não tem o papel (produção em todos; vendedor nos de gestão).
  const i = fake.ids;
  const restricted = ["/anuncios/funil", "/configuracoes/conexoes/google", "/configuracoes/qualidade", `/site/paginas/${i.page}/previa?versao=${i.version}`];
  const commercial = ["/calendario/campanhas", "/carteira/feedback", `/carteira/feedback/${i.feedback}`, `/empresas/${i.company}/memoria`,
    "/estudio/calendario", "/estudio/marca", "/kits/configurar", "/marketing/materiais", "/processos", `/processos/${i.process}`,
    "/reunioes", `/reunioes/${i.meeting}`, "/skills", `/skills/${i.skill}`];
  const files = [`/empresas/${i.company}/memoria/exportar`, `/reunioes/${i.meeting}/exportar`, `/marketing/materiais/${i.material}`,
    `/configuracoes/privacidade/${i.contact}/exportar`];
  const cookie = `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(session())).toString("base64url")}; ws=${fake.full}`;
  try {
    for (const [who, pages] of [["production", [...restricted, ...commercial]], ["sales", restricted]] as const) {
      await role(who);
      for (const path of pages) {
        await go(path);
        await expect(`${who} não abre ${path}`, has("This page could not be found"));
      }
    }
    await role("production");
    for (const path of files) {
      done++;
      const res = await fetch(APP + path, { headers: { cookie }, redirect: "manual" });
      await res.arrayBuffer();
      if (res.status !== 404) fail(`produção baixou ${path}: status ${res.status}`);
      else report.push(`fluxo ok: produção não baixa ${path}`);
    }
  } finally {
    await role("owner");
  }
  report.push(`fluxos conferidos: ${done}`);
}
