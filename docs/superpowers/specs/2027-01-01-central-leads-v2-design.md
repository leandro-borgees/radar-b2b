# Central de Leads v2 — agente de prospecção sob demanda

## Intenção

O dono quer abrir o Claude Code, pedir "execute o agente de prospecção" e, sem
mais intervenção além de permissões obrigatórias de ferramenta, receber ao
final um lote de oportunidades comerciais já pesquisadas, enriquecidas,
classificadas em A/B/C e importadas no Radar B2B, prontas para revisar em
`/sinais`. A motivação (`project_nock_lead_api_avaliacao.md`): achar empresa
com motivo concreto de comprar kit/brinde/embalagem personalizada agora, com
origem, contato e abordagem sugerida — sem contratar Nock/Hunter/Apollo e sem
automatizar o LinkedIn diretamente (decisão do dono, reafirmada nesta sessão).

## Goals

- Execução disparada manualmente, uma vez por pedido; nunca recorrente.
- Dentro de uma execução, autonomia real: o agente escolhe os termos da
  biblioteca, pesquisa um de cada vez, analisa, refina e decide quando parar,
  sem pedir aprovação por consulta.
- Biblioteca completa (165+ termos) das duas frentes: demanda explícita
  (brindes/kits/embalagens) e sinal antecipado (feiras, convenções,
  inaugurações, aniversários, lançamentos, franquias, contratação em volume).
- Descoberta de publicações do LinkedIn **indexadas** via mecanismo de busca
  autorizado (`site:linkedin.com/posts ...`), nunca acesso direto automatizado
  à plataforma.
- Resultado de busca manual assistida no LinkedIn (você ou eu navegando ao
  vivo, uma consulta por vez, com Claude in Chrome) entra no mesmo pipeline de
  qualificação/importação — como mais uma origem, nunca como gatilho de loop.
- Classificação A/B/C explicável reaproveitando `scoring/score.ts`.
- Deduplicação e checkpoint via o que já existe (`signals`, `research_runs`),
  sem reinventar arquivo local/manifest.
- Importação automática do lote válido para o Radar ao final da execução
  (sem passo de aprovação por item — aceitar vira oportunidade continua
  sendo decisão humana depois, em `/sinais`, como hoje).
- Relatório final no chat: execução, queries rodadas, achados por classe,
  link para `/sinais`.

## Non-goals

- Nenhum cron, worker residente, agendador ou execução recorrente.
- Nenhuma automação de navegador contra o LinkedIn (scraping, login
  automatizado, extração de post por bot). Isso permanece fora por violar o
  termo de uso da plataforma — inegociável, independente de quem pede.
- Nenhuma nova integração paga (Hunter.io, Nock, Brave API nova, etc.); usa só
  a busca web do provedor de IA já configurado (`intel/web-search.ts`).
- Nenhuma tela nova de "rodar agente" no frontend do Radar — ele continua
  sendo só destino/visualização (`/sinais`, `/sinais/pesquisas` já servem).
- Nenhuma migração, deploy ou push para `main` sem pedido específico.
- Sem disparo de mensagem comercial automática.

## Anti-goals

- Prometer quantidade de leads por execução.
- Inventar contato, CNPJ ou evento sem evidência.
- Classificar A só por nome de empresa grande ou score numérico.
- Deixar "impossibilidade de automatizar o LinkedIn" reduzir as outras frentes
  (demanda explícita, feiras, franquias, etc. seguem com escopo completo).

## Restrições do projeto

- `CLAUDE.md`: falha fechada, efeito externo atrás de `ALLOW_LIVE_*`,
  e-mail/site/lead é dado não confiável, LGPD (retenção/descadastro), RLS em
  tabela nova, sem reset/seed destrutivo, só dono autoriza migração/deploy.
- Cota diária de pesquisa já existe (`DAILY_LIMIT` em `intel/quota.ts`) — a
  execução do agente consome dessa mesma cota, não ganha uma paralela.
- Workspace/tenant sempre resolvido no servidor (nunca por parâmetro confiado
  à entrada).

## Approaches consideradas

1. **Orquestração fina sobre `runResearch`/`signal.ts`/`score.ts` (escolhida).**
   Uma função nova chama `runResearch` uma vez por termo selecionado da
   biblioteca, em sequência, analisando cada retorno antes de decidir o
   próximo termo (repetir com refinamento, pular, ou parar). Usa o banco
   (`signals`, `research_runs`) como checkpoint — sem necessidade de
   manifest/JSONL local. Menor código novo, nenhuma duplicação de regra de
   negócio, reaproveita cota e dedupe já existentes.
2. **Checkpoint em arquivo local (JSONL) antes do upload, como o Prompt V2
   pedia literalmente.** Rejeitada: o banco já cumpre esse papel (sinal novo
   fica em `needs_review` até confirmado) e criar uma segunda fonte de
   verdade (arquivo) arriscaria divergir do banco sem ganho real, para um
   projeto que já não tem staging.
3. **Scraper de navegador contra o LinkedIn (caminho A do Prompt V2).**
   Rejeitada de saída: viola o termo de uso da plataforma, independente de
   ser disparada manualmente ou não.

## Como fica (decidido)

- **Biblioteca de termos** — `src/modules/signals/prospecting-library.ts`:
  lista tipada das duas frentes (demanda explícita / sinal antecipado), cada
  termo com categoria, prioridade e um molde de query (`{mes}`/`{ano}`
  resolvidos na hora). Inclui variantes `site:linkedin.com/posts "..."` para
  descoberta indexada, lado a lado com as demais. Inclui as 165 expressões do
  Prompt V2 (seções 4 e 5), sem early-exit: o agente decide quais usar.
- **Orquestração** — `src/modules/signals/prospecting.ts`: `runProspecting`
  recebe `{ db, workspaceId, userId, today, search, profile, budget }`;
  seleciona um lote de termos (prioriza frentes com histórico fraco em
  `research_runs`/`sourceMetrics`, cobre as duas frentes), chama `runResearch`
  termo a termo, lê o retorno (itens, notice, erro de cota/fonte) e decide:
  repetir com refinamento (termo mais curto/sem ano), avançar, ou encerrar
  (orçamento, cota diária atingida, ou termos relevantes esgotados). Sem
  aprovação por termo. Produz um resumo agregado (queries rodadas, achados
  por classe A/B/C via `classOf`/`computeScore`, duplicados, erros).
- **Resultado manual do LinkedIn** — mesma entrada que já existe
  (`candidateSchema` + `saveFound`/`storeSignals`); documentar no agente que
  um achado trazido de busca manual assistida vira candidato e entra por
  aqui, não por uma rota nova.
- **Invocação** — script `scripts/prospect.ts` (padrão de `scripts/bootstrap.ts`,
  `npm run worker -- --once`): lê workspace da Geobrindes do `.env.local`,
  chama `runProspecting`, imprime relatório. Comando novo `npm run prospect --
  -- --budget 20 --frente todas|explicita|sinais`. Agente persistente do
  Claude Code (`.claude/agents/linkedin-prospeccao.md`) documenta quando/how
  invocar esse script via Bash e como relatar o resultado ao dono — é o que
  o dono abre e pede a execução.
- **Import automático** = o que `storeSignals` já faz (upsert com
  `onConflict workspace_id,dedupe_key`), sem passo extra.

## O que fica para quem implementar

- Escolher a heurística exata de seleção/refinamento de termos (pode começar
  simples: embaralhar dentro de cada frente respeitando prioridade, sem
  repetir query já rodada nos últimos N dias via `research_runs.request`).
- Testes: biblioteca de termos (resolve `{mes}`/`{ano}`), seleção respeita
  orçamento e cota diária, refinamento quando resultado vier vazio/ruidoso,
  relatório final bate com o que foi salvo, nenhuma chamada ao LinkedIn
  diretamente (só `site:linkedin.com/posts` como texto de query para o
  provedor de busca já existente).
- Atualizar `CLAUDE.md`/memória do projeto ao final, registrando o que foi
  entregue e o que ainda depende de homologação com dado real.
