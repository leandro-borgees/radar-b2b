/**
 * Abre todas as telas do app (build de produção) contra o Supabase falso, num Chrome já instalado
 * dirigido por DevTools Protocol, em desktop e 375px. Sai com código 1 em regressão crítica
 * (lista em EXCEPTIONS o que é esperado). Uso (depois de `npm run build`):
 *   bash -c ". tests/ui/env.sh && npx tsx tests/ui/crawl.ts [pasta-das-capturas]"
 * Verificação completa (build, telas, acessibilidade e formulários): npm run test:ui
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { session } from "./fake-supabase";
import { start } from "./serve";
import { TOKENS } from "./seed";

const APP = "http://localhost:3000";
const CHROME = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
const SHOTS = process.argv[2];
const SHOOT = new Set(["/inicio", "/hoje", "/funil", "/funil/{opp}", "/empresas", "/cotacoes/{quote}", "/whatsapp/{conv}", "/comando", "/p/{token}", "/s/ficticia-cheia"]);
/** O que aparece e não é regressão: cada exceção diz em que fase vale e por quê. */
const EXCEPTIONS: { phase: RegExp; problem: RegExp; why: string }[] = [
  { phase: /^inexistente$/, problem: /^(status 404|página não encontrada|HTTP 404 )/,
    why: "a fase abre ids que não existem: 404 é o resultado esperado" },
  { phase: /^inexistente$/, problem: /^400 GET 22P02:/,
    why: "id que não é UUID: o banco recusa e a tela mostra 'não encontrada' (o status continua conferido)" },
  { phase: /./, problem: /^(console\.warning|não estabilizou)/,
    why: "aviso ou rede lenta na máquina do CI: fica no relatório, não reprova" },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* eslint-disable @typescript-eslint/no-explicit-any -- mensagens do DevTools Protocol */
const need = (name: string) => { if (process.env[name] === undefined) throw new Error("carregue tests/ui/env.sh antes"); };

async function main() {
  need("NEXT_PUBLIC_SUPABASE_URL");
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL!.startsWith("http://127.0.0.1:")) throw new Error("só roda contra o Supabase falso local");
  if (!CHROME) throw new Error("Chrome/Edge não encontrado (defina CHROME_PATH)");
  const fake = await start(54321);
  const { ids, empty, full } = fake;

  let serverLog = "";
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", "3000"], { env: process.env });
  app.stdout.on("data", (d) => (serverLog += d));
  app.stderr.on("data", (d) => (serverLog += d));
  const profile = mkdtempSync(join(tmpdir(), "radar-ui-"));
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9333", `--user-data-dir=${profile}`, "--no-first-run",
    "--disable-background-networking", "--disable-component-update", "--disable-sync",
    // O runner do CI não permite a sandbox do Chrome; ele só abre o app local com dados fictícios.
    ...(process.env.CI ? ["--no-sandbox"] : []),
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1", "about:blank"], { stdio: "ignore" });
  const report = { push: (line: string) => console.log(line) };
  const failures: string[] = [];
  const fail = (line: string) => { failures.push(line); report.push(`FALHA ${line}`); };
  try {
    for (let i = 0; !serverLog.includes("Ready"); i++) { if (i > 100) throw new Error("app não subiu: " + serverLog); await sleep(200); }
    let target: { webSocketDebuggerUrl: string } | undefined;
    for (let i = 0; !target && i < 100; i++) {
      await sleep(200);
      try { target = (await (await fetch("http://127.0.0.1:9333/json/list")).json()).find((t: { type: string }) => t.type === "page"); } catch { /* subindo */ }
    }
    const ws = new WebSocket(target!.webSocketDebuggerUrl);
    await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
    let seq = 0, loaded = false;
    const pending = new Map<string, string>();
    const waiting = new Map<number, (v: any) => void>();
    const events: string[] = [];
    let docStatus = 0;
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data));
      if (msg.id) return waiting.get(msg.id)?.(msg);
      const p = msg.params;
      // Pré-carga de links (_rsc) nunca "termina" no protocolo: não conta.
      if (msg.method === "Network.requestWillBeSent" && !p.request.url.includes("_rsc=")) pending.set(p.requestId, p.type + " " + p.request.method + " " + p.request.url.replace(APP, ""));
      if (msg.method === "Network.loadingFinished" || msg.method === "Network.loadingFailed") pending.delete(p.requestId);
      if (msg.method === "Page.loadEventFired") loaded = true;
      if (msg.method === "Network.responseReceived") {
        if (p.type === "Document") docStatus = p.response.status;
        if (p.response.status >= 400) events.push(`HTTP ${p.response.status} ${p.response.url.replace(APP, "")}`);
      }
      if (msg.method === "Runtime.exceptionThrown") events.push(`exceção JS: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`.slice(0, 300));
      if (msg.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning")) {
        events.push(`console.${p.type}: ${p.args.map((a: any) => a.value ?? a.description).join(" ")}`.slice(0, 300));
      }
      if (msg.method === "Log.entryAdded" && p.entry.level === "error" && p.entry.source !== "network") events.push(`log: ${p.entry.text}`.slice(0, 300));
    };
    const cdp = (method: string, params: object = {}) => new Promise<any>((ok, bad) => {
      const id = ++seq;
      waiting.set(id, (v) => (v.error ? bad(new Error(`${method}: ${v.error.message}`)) : ok(v.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
    const js = async <T>(expression: string) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value as T;
    for (const d of ["Page", "Runtime", "Network", "Log"]) await cdp(`${d}.enable`);
    const size = (mobile: boolean) => cdp("Emulation.setDeviceMetricsOverride",
      { width: mobile ? 375 : 1280, height: mobile ? 812 : 800, deviceScaleFactor: 1, mobile });
    async function settle() {
      let quiet = 0;
      let i = 0;
      for (; i < 80 && quiet < 3; i++) {
        await sleep(100);
        quiet = loaded && !pending.size && !(await js<boolean>("!!document.querySelector('[aria-busy=true]')").catch(() => true)) ? quiet + 1 : 0;
      }
      if (quiet < 3) events.push(`não estabilizou: loaded=${loaded} pendentes=${[...pending.values()].join(", ")}`);
    }
    async function go(url: string) {
      loaded = false; pending.clear(); docStatus = 0; events.length = 0;
      await cdp("Page.navigate", { url: APP + url });
      await settle();
    }

    // Login pela própria tela, com a conta fictícia da semente.
    await size(false);
    await go("/login");
    loaded = false;
    await js(`document.querySelector('[name=email]').value='dono@ficticio.invalid';document.querySelector('[name=password]').value='senha-ficticia-de-teste';document.querySelector('form').requestSubmit()`);
    await sleep(1500);
    const after = await js<string>("location.pathname");
    report.push(`login pela tela -> ${after} ${events.join(" | ")}`);
    if (after !== "/operacoes") throw new Error("login falhou: " + after);

    const i = ids;
    // UI_ONLY=/rota,/rota abre só essas telas, sem as variações nem as rotas de arquivo.
    const only = process.env.UI_ONLY?.split(",");
    const listed: [string, string][] = [
      "/", "/operacoes", "/inicio", "/hoje", "/agentes", `/agentes/{task}`, "/anuncios", "/anuncios/autorizacoes", "/anuncios/conexoes", "/anuncios/metricas",
      "/anuncios/recomendacoes", "/anuncios/{campaign}", "/artes", "/artes/{quote}", "/assistente", "/atendimento", "/atendimento/conhecimento", "/atendimento/{opp}",
      "/cadencias", "/calendario", "/carteira", "/catalogo", "/catalogo/pendencias", "/catalogo/{product}", "/comando", "/comando/aprovacoes", "/concorrencia",
      "/configuracoes", "/configuracoes/auditoria", "/configuracoes/carteira", "/configuracoes/conexoes", "/configuracoes/provedores", "/configuracoes/equipe", "/configuracoes/etapas",
      "/configuracoes/operacao", "/configuracoes/radar", "/configuracoes/tarefas", "/cotacoes", "/cotacoes/financeiro", "/cotacoes/gerar", "/cotacoes/pedido/{request}",
      "/cotacoes/{quote}", "/empresas", "/empresas/contatos", "/empresas/contatos/{contact}", "/empresas/localizar", "/empresas/qualidade", "/empresas/{company}",
      "/estudio", "/estudio/briefing/{brief}", "/estudio/{asset}", "/funil", "/funil/triagem", "/funil/{opp}", "/kits", "/licitacoes", "/licitacoes/{tender}",
      "/marketing", "/marketing/canais", "/parceiros", "/parceiros/{partnership}", "/producao", "/producao/{order}", "/radar", "/radar/eventos/{event}",
      "/radar/fontes", "/radar/fontes/{source}", "/radar/importar", "/radar/pesquisa", "/radar/revisoes", "/reativacao", "/reativacao/assistente",
      "/reativacao/importar", "/reativacao/importar/{batch}", "/reativacao/{company}", "/relatorios", "/resultados", "/resultados/estrategia",
      "/resultados/experimentos", "/resultados/simulador", "/sinais", "/sinais/fontes", "/site", "/site/paginas/{page}", "/vendas", "/whatsapp",
      "/whatsapp/automacoes", "/whatsapp/conexao", "/whatsapp/modelos", "/whatsapp/{conv}",
      "/s/ficticia-cheia", "/s/ficticia-cheia/cotar", "/s/ficticia-cheia/produto/caneca", "/s/ficticia-cheia/categoria/canecas", "/s/ficticia-cheia/campanha/feira",
      "/anuncios/funil", "/calendario/campanhas", "/carteira/feedback", "/carteira/feedback/{feedback}", "/configuracoes/conexoes/google", "/configuracoes/qualidade", "/empresas/{company}/memoria", "/estudio/calendario", "/estudio/marca", "/kits/configurar", "/marketing/materiais", "/processos", "/processos/{process}", "/reunioes", "/reunioes/{meeting}", "/skills", "/skills/{skill}", "/site/paginas/{page}/previa?versao={version}", "/s/ficticia-cheia/material/checklist",
      "/resultados/estrategia/textos", "/concorrencia/coleta", "/marketing/contato", "/atendimento/webchat",
      "/sinais/pesquisas", "/configuracoes/email", "/configuracoes/saude", "/configuracoes/privacidade", "/configuracoes/privacidade/{contact}",
      "/resultados/tempo",
      "/p/{token}", "/arte/{arttoken}", "/convite/{invite}", "/sem-acesso", "/login", "/senha", "/senha/nova",
    ].map((p) => [p, p] as [string, string]).filter(([p]) => !only || only.includes(p));
    const values: Record<string, string> = { ...i, token: TOKENS.proposal, arttoken: TOKENS.art, invite: TOKENS.invite,
      request: (await fake.pg.query<{ id: string }>("select id from quote_requests")).rows[0].id };
    const real = (p: string) => p.replace(/\{(\w+)\}/g, (_, k) => values[k]);

    const seen = new Set<string>();
    // Devolvem arquivo (não são tela): conferidas à parte, no fim.
    const download = /\/(export|exportar|modelo|arquivo|mockup|anexos|media)(\/|\?|$)|\/marketing\/materiais\/[0-9a-f-]{36}|\/api\//;
    const found = new Set<string>();
    let opened = 0;
    async function visit(label: string, url: string, phase: string, mobile: boolean) {
      await size(mobile);
      const logFrom = serverLog.length, errFrom = fake.errors.length;
      await go(url);
      opened++;
      const info = await js<{ path: string; title: string; error: boolean; missing: boolean; wide: number; offenders: string[]; clipped: string[]; links: string[] }>(`(() => {
        const vw = document.documentElement.clientWidth;
        const scrolls = (e) => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true; return false; };
        const name = (e) => e.tagName.toLowerCase() + '.' + String(e.className).split(' ').slice(0,4).join('.') + ' "' + (e.textContent||'').trim().slice(0,40) + '"';
        const all = [...document.body.querySelectorAll('*')];
        const out = all.filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > vw + 1 && !scrolls(e); });
        const clipped = all.filter((e) => { const s = getComputedStyle(e); return !/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && /(hidden|clip)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 2 && e.clientWidth > 2 && s.textOverflow !== 'ellipsis'; });
        const text = document.body.innerText;
        return { path: location.pathname, title: (document.querySelector('h1')?.textContent || text.slice(0, 60)).trim(),
          error: /Não foi possível carregar|Application error|Internal Server Error|Algo deu errado/.test(text),
          missing: /This page could not be found/.test(text),
          wide: document.documentElement.scrollWidth - vw, offenders: out.slice(0, 4).map(name), clipped: clipped.slice(0, 3).map(name),
          links: [...document.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute('href')) };
      })()`);
      info.links.forEach((l) => found.add(l.split("#")[0]));
      const server = serverLog.slice(logFrom).trim();
      const db = fake.errors.slice(errFrom).map((e) => `${e.status} ${e.method} ${e.message} <= ${e.path.slice(0, 200)}`);
      const problems = [
        docStatus >= 400 ? `status ${docStatus}` : "", info.error ? "tela de erro" : "", info.missing ? "página não encontrada" : "",
        info.wide > 1 ? `rolagem horizontal +${info.wide}px: ${info.offenders.join("; ")}` : "",
        info.clipped.length ? `cortado: ${info.clipped.join("; ")}` : "",
        ...events.filter((e) => !e.includes(":54321/favicon.ico")), ...db, server ? `servidor: ${server.slice(0, 600)}` : "",
      ].filter(Boolean);
      const moved = info.path !== url.split("?")[0] ? ` -> ${info.path}` : "";
      report.push(`${phase} ${mobile ? "375" : "1280"} ${label}${moved} [${info.title.slice(0, 40)}]${problems.length ? "\n    " + problems.join("\n    ") : ""}`);
      const critical = problems.filter((p) => !EXCEPTIONS.some((e) => e.phase.test(phase) && e.problem.test(p)));
      if (critical.length) failures.push(`${phase} ${mobile ? "375" : "1280"} ${label}: ${critical.join(" | ").slice(0, 600)}`);
      if (SHOTS && phase === "cheia" && SHOOT.has(label)) {
        mkdirSync(SHOTS, { recursive: true });
        const shot = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 60 });
        const file = label.replace(/[{}]/g, "").replace(/^\//, "").replace(/\//g, "-");
        writeFileSync(join(SHOTS, `${file}-${mobile ? "375" : "1280"}.jpg`), Buffer.from(shot.data, "base64"));
      }
    }

    for (const phase of (process.env.UI_PHASES?.split(",") ?? ["cheia", "vazia"])) {
      await cdp("Network.setCookie", { name: "ws", value: phase === "cheia" ? full : empty, url: APP });
      found.clear();
      const routes = phase === "cheia" ? listed
        // Vazia: listas e telas sem id; ids da outra operação não valem aqui.
        : listed.filter(([p]) => !p.includes("{") && !p.startsWith("/s/")).concat(only ? [] : [["/s/ficticia-vazia", "/s/ficticia-vazia"], ["/s/ficticia-vazia/cotar", "/s/ficticia-vazia/cotar"]]);
      for (const [label] of routes) {
        for (const mobile of [false, true]) await visit(label, real(label), phase, mobile);
        seen.add(phase + real(label));
      }
      if (only) continue;
      // Variações que as próprias telas oferecem (abas, filtros, páginas).
      for (const link of [...found].filter((l) => !download.test(l) && l.includes("?") && !seen.has(phase + l)).slice(0, 80)) {
        await visit(link, link, phase + "+link", true);
      }
      for (const link of [...found].filter((l) => !download.test(l) && !l.includes("?") && !seen.has(phase + l))) {
        if (!listed.some(([p]) => real(p) === link)) await visit(link, link, phase + "+link", true);
      }
    }

    // UI_SCRIPT=a.ts,b.ts: roteiros extras, em ordem, com o navegador já logado.
    for (const script of process.env.UI_SCRIPT?.split(",") ?? []) {
      await (await import(pathToFileURL(script).href)).default({ fake, go, js, size, settle, events, report, fail, cdp, APP, serverLog: () => serverLog, status: () => docStatus, arm: () => { loaded = false; events.length = 0; } });
    }
    if (only) return;

    // Id que não existe (ou não é id): a tela deve dizer "não encontrada", sem erro 500.
    await cdp("Network.setCookie", { name: "ws", value: full, url: APP });
    for (const [label] of listed.filter(([p]) => p.includes("{"))) {
      for (const bad of ["00000000-0000-4000-8000-00000000ffff", "nao-existe"]) {
        await visit(`${label} (${bad.slice(0, 3)})`, label.replace(/\{\w+\}/g, bad), "inexistente", true);
      }
    }

    // Rotas que devolvem arquivo ou redirecionam (sem tela).
    const cookie = `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(session())).toString("base64url")}; ws=${full}`;
    for (const path of [`/artes/arquivo/${i.art}`, `/artes/mockup/${i.mockup}`, "/empresas/exportar", `/estudio/${i.asset}/exportar`,
      `/funil/${i.opp}/anexos/${i.anexo}`, "/relatorios/export", "/resultados/export", "/configuracoes/carteira/modelo", "/whatsapp/media/00000000-0000-4000-8000-000000000000",
      "/senha/confirmar", `/marketing/materiais/${i.material}`, `/empresas/${i.company}/memoria/exportar`, `/reunioes/${i.meeting}/exportar`,
      `/configuracoes/privacidade/${i.contact}/exportar`, "/api/oauth/connectors", "/api/oauth/connectors/callback", `/convite/${TOKENS.invite}/confirmar`, "/api/cron", "/api/oauth/google", "/api/oauth/google/callback", "/api/oauth/meta",
      "/api/oauth/meta/callback", "/api/webhooks/whatsapp", "/api/webhooks/meta-leads"]) {
      const logFrom = serverLog.length, errFrom = fake.errors.length;
      const res = await fetch(APP + path, { headers: { cookie }, redirect: "manual" });
      await res.arrayBuffer();
      const extra = [...fake.errors.slice(errFrom).map((e) => e.message), serverLog.slice(logFrom).trim().slice(0, 500)].filter(Boolean);
      if (res.status >= 500) failures.push(`rota ${res.status} ${path}`);
      report.push(`rota ${res.status} ${path} ${res.headers.get("location") ?? res.headers.get("content-type") ?? ""}${extra.length ? "\n    " + extra.join("\n    ") : ""}`);
    }
    report.push(`aberturas de tela: ${opened}`);
  } finally {
    report.push(failures.length ? `\nREPROVADO: ${failures.length} regressão(ões)\n- ${failures.join("\n- ")}` : "\nAPROVADO: nenhuma regressão crítica");
    if (failures.length) process.exitCode = 1;
    chrome.kill(); app.kill(); fake.server.close();
    await sleep(1000);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1); });
