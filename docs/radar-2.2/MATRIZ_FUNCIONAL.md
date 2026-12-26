# Matriz funcional — Radar 2.2 (26/12/2026)

Base: `git log 67cbfa8..HEAD`, o código e as matrizes anteriores ([2.1](../radar-2.1/MATRIZ_FUNCIONAL.md), [fases do 2.0](../radar-2.0/HOMOLOGACAO.md)).

Colunas: **Cod** implementado · **Int** ligado ao fluxo · **Tst** teste local (PGlite e provedores simulados) · **E2E** navegador com staging · **Real** homologado. S = sim, P = parcial, N = não. Origem: 0 = 2.0, 1 = 2.1, 2 = 2.2. Responsável pelo que falta: **C** código, **D** dono, **P** provedor. Sem commit indicado = versão 2.1 ou anterior.

**Indicadores (69 requisitos, contados das linhas):** implementado 47 sim, 16 parcial, 6 não. Ligado ao fluxo 56 sim, 4 parcial, 9 não. Teste local 52 sim, 8 parcial, 9 não. E2E com staging 0. Homologado 0. O 2.2 não está publicado e a `0025` não foi aplicada.

| ID | Requisito | Origem | Cod | Int | Tst | E2E | Real | Evidência | Falta / bloqueio |
|---|---|---|---|---|---|---|---|---|---|
| R05.1 | Pesquisa web com fonte citada | 0,1 | S | S | S | N | N | `research` | D: chave Anthropic |
| R05.2 | Descoberta recorrente e fontes sugeridas | 2 | S | S | S | N | N | 8fb265a `sources-recheck` | D: chave; custo por busca |
| R05.3 | Aprovar, rejeitar, desativar fonte | 2 | S | S | S | N | N | 8fb265a | — |
| R05.4 | Reconsulta por idade; removido, adiado, cancelado | 2 | S | S | S | N | N | 8fb265a | D: fontes reais |
| R05.5 | Extração com fato x inferência; sinal para revisão | 0,1 | P | S | S | N | N | `signals`, `intel` | extração por fonte varia (C) |
| R05.6 | Deduplicação e revisão de correspondências | 0 | S | S | S | N | N | `radar`, `sources-recheck` | — |
| R05.7 | Segurança de URL (SSRF, robots, limites) | 0 | S | S | S | N | N | `radar/net`, `guards` | revisão no ambiente publicado |
| R05.8 | Cota diária e mensal atômica, antes da API | 2 | S | S | S | N | N | f6cad3b `search-quota` | — |
| R05.9 | Diretor aciona descoberta e pesquisa | 0,2 | S | S | S | N | N | 8fb265a `intel` | D: ligar agentes |
| R06.1 | Enriquecimento com evidência por campo | 0,1 | P | S | S | N | N | `enrichment`, `contacts` | D: amostra de 30–50 |
| R06.2 | Normalização, dedupe e fila de qualidade | 0,1 | P | S | S | N | N | `contacts` | precisão não medida |
| R06.3 | Adapter de provedor B2B autorizado (opcional) | 2 | N | N | N | N | N | — | D: contrato; C depois |
| R07.1 | Ciclo do diretor em DAG, paralelo, retomada | 0,1 | S | S | S | N | N | `orchestration`, `agents` | D: ligar agentes |
| R07.2 | Agenda por fuso, dias úteis, janela | 1 | S | S | S | N | N | `orchestration`, `scoring` | — |
| R07.3 | Pausa geral e revogação impedem efeitos | 1,2 | P | S | S | N | N | `pause`, 0cfe934 | D decide: WhatsApp agendado à mão sai na pausa |
| R07.4 | Quotas de IA, pesquisa, mídia, e-mail, WhatsApp | 1,2 | S | S | S | N | N | f6cad3b, 0cfe934, 8e43a25 `radar22-lacunas` | D: limites |
| R07.5 | Score explicável e SLA com feriados | 0,1 | S | S | S | N | N | `scoring` | dados reais |
| R07.6 | Alerta externo por e-mail, com preferências e dedupe | 2 | S | S | S | N | N | 62061cc `alerts` | D: Resend e destinatário |
| R07.7 | Alerta por push web | 2 | N | N | N | N | N | — | e-mail atende o "e/ou" |
| R07.8 | Painéis /comando e /hoje | 0,1 | S | S | P | N | N | `tests/ui` (Supabase falso) | Preview |
| R08.1 | E-mail de relacionamento, webhook, descadastro | 1 | S | S | S | N | N | `email` | D: domínio e DNS |
| R08.2 | Limite diário e por endereço atômico | 2 | S | S | S | N | N | 0cfe934 `email-quota` | — |
| R08.3 | Cadências com prévia, janela e parada | 0,1 | S | S | S | N | N | `cadence` | — |
| R08.4 | Provedor de prospecção fria | 2 | N | N | N | N | N | — | D/P: Resend proíbe; segue manual |
| R08.5 | WhatsApp oficial: templates, janela, opt-out | 0,1 | S | S | S | N | N | `whatsapp` | D: app Meta |
| R08.6 | Métricas por canal (preparado a ganho, custo) | 2 | S | S | P | N | N | 0180ef1 `contact-channels` | custo é o mensal informado, sem rateio |
| R09.1 | Webchat no site com aviso, limites e handoff | 2 | S | S | S | N | N | fe9b491 `webchat` | D: ligar em /atendimento/webchat |
| R09.2 | Atendimento omnicanal num núcleo só | 2 | S | S | S | N | N | 88fb15a `email-conversation` | D: caixa de recebimento no Resend |
| R09.3 | Qualificação e catálogo sem inventar preço | 1 | S | S | S | N | N | `attendance` | D: catálogo real |
| R09.4 | Cotação versionada com margem e aprovação | 0,1 | S | S | S | N | N | `sales` | D: custos e margem |
| R09.5 | Envio automático de proposta validada | 2 | S | S | S | N | N | fe9b491, 88fb15a | D: ligar; WhatsApp ou e-mail |
| R09.6 | Proposta pública: aceitar, recusar, revisar | 0,2 | S | S | S | N | N | fe9b491 | — |
| R09.7 | Arte, pedido, produção, handoff | 0 | S | S | S | N | N | `production`, `sales` | — |
| R10.1 | OAuth e contas Google/Meta por operação | 0,1 | S | S | P | N | N | `ads` | D/P: apps, token, conta |
| R10.2 | Pausa, reativação, verba com autorização e conferência | 1 | S | S | S | N | N | `ads-adapter` | D: campanha de teste |
| R10.3 | Teto mensal por autorização | 2 | S | S | S | N | N | 497e504 `…delta22` | depende de métricas importadas |
| R10.4 | Landing pages por intenção | 1 | S | S | P | N | N | `site` | D: fotos, produtos, publicar |
| R10.5 | Leads de site, Google e Meta sem duplicar | 0,1 | S | S | S | N | N | `ad-leads` | D: contas |
| R10.6 | Atribuição primeira/última e denominadores | 1,2 | S | S | S | N | N | 497e504 | dados reais |
| R10.7 | Conversões autorizadas e idempotentes | 0 | S | S | S | N | N | `ads`, `maintenance` | D: autorização |
| R11.1 | Texto e imagem com aprovação e custo | 0 | S | S | S | N | N | `studio` | D: chave OpenAI |
| R11.2 | Vídeo com download seguro e sem gerar em dobro | 1,2 | S | S | S | N | N | 497e504 | D: Runway e migração 0025 |
| R11.3 | Armazenamento privado aceitando MP4 | 2 | P | N | N | N | N | `0025` | D: pedir a migração |
| R12.1 | Parcerias com evidência e comissão | 0,1 | S | S | S | N | N | `partnerships`, `delta12` | D: regras; chave |
| R12.2 | PNCP: editais, PCA, atas, contratos | 0,1 | P | S | S | N | N | `pncp*`, `tenders` | PCA só de órgãos acompanhados |
| R12.3 | Retenção e reativação sem duplo envio | 1,2 | S | S | S | N | N | 25ada23 | D: histórico de pedidos |
| R12.4 | Concorrência: histórico, mudança, recomendação | 0,2 | S | S | S | N | N | 25ada23, 8e43a25 | coleta assistida com aprovação; D: fontes permitidas |
| R13.1 | Relatórios com denominador, amostra e ausentes | 0,2 | P | S | S | N | N | `reports`, `learning`, 8e43a25 | conferir se falta recorte, ex.: por agente (C) |
| R13.2 | Versões aprovadas, comparação e restauração | 2 | P | S | S | N | N | 25ada23, 8e43a25 | ICP, pesos, cadências e duas orientações de prompt; demais prompts não (C) |
| R13.3 | Experimentos A/B com limites e parada | 2 | S | S | S | N | N | 25ada23 `aprendizado-…` | amostra real |
| R13.4 | Simulador offline com sensibilidade | 2 | S | S | S | N | N | 25ada23 | — |
| R13.5 | Plano semanal do analista | 2 | P | S | P | N | N | `learning`, relatórios do diretor | conferir com dados reais (C) |
| R13.6 | Avaliação da qualidade da IA em casos de teste | 2 | P | P | S | N | N | 8e43a25 `ai-eval` | só com simulador; D: chave para medir o modelo |
| R14.1 | Staging/Preview isolado | 1,2 | N | N | N | N | N | — | D: segundo Supabase |
| R14.2 | Backup verificado, restore, RPO/RTO | 1,2 | N | N | N | N | N | `BACKUP_RESTORE.md` (proposta) | D |
| R14.3 | LGPD: exportar, corrigir, anonimizar | 1,2 | P | S | S | N | N | b9659c3 `privacy-purge` | limites em `SEGURANCA.md` |
| R14.4 | Expurgo por categoria com prévia e aprovação | 2 | S | S | S | N | N | b9659c3 | D: definir prazos |
| R14.5 | Carteira protegida configurável | 2 | N | N | N | N | N | 0008 mantém desligada | D decide; C |
| R14.6 | RLS e papéis, teste cruzado | 0,1 | S | S | S | N | N | `rls-matrix` (sem pulo) | conferir em produção |
| R14.7 | Logs com correlação e monitor externo | 2 | P | P | N | N | N | logs JSON | D: monitor; C: agregação |
| R14.8 | Saúde, heartbeat, fila | 1,2 | S | S | S | N | N | `operations` | observar cron |
| R14.9 | Volume multitenant em staging | 1,2 | P | N | P | N | N | `volume` (local) | Preview |
| R15.1 | Estados, filtros, paginação, links origem–venda | 0,2 | P | S | P | N | N | 9afec09, `tests/ui` | revisão tela a tela (C) |
| R15.2 | Acessibilidade e desktop/celular | 1,2 | P | S | S | N | N | 9afec09 `tests/ui/a11y` | leitor de tela e aparelho real não testados |
| R15.3 | E2E de navegador que falha no CI | 2 | S | P | S | N | N | `tests/ui` (Supabase falso), job `navegador` | CI nunca rodou no GitHub; Preview |
| R15.4 | Configuração guiada por provedor | 2 | S | S | S | N | N | `/configuracoes/provedores`, `setup-providers` | resultado do teste não fica gravado; chamada real não feita |
| R18.1 | CI com lint, typecheck, teste, build | 2 | S | P | N | N | N | 6c83024 (mais o job `navegador`) | nunca executado no GitHub |
| R18.2 | Migrações validadas em cópia do esquema | 2 | P | N | P | N | N | PGlite aplica do zero | staging |
| R04.1 | Travas ALLOW_LIVE_* e autorização por operação | 0,1 | S | S | S | N | N | `guards` | — |

## Fases do 2.0
| Fase | IDs |
|---|---|
| 1 Fundação de agentes | R07.1–R07.4, R04.1 |
| 2 Radar de inteligência | R05 |
| 3 Enriquecimento | R06 |
| 4 Priorização | R07.5 |
| 5 Prospecção e cadências | R08 |
| 6 Atendimento | R09.1–R09.3 |
| 7 Marketing | R10, R12.4 |
| 8 Estúdio | R11 |
| 9 Catálogo e orçamentos | R09.4–R09.7 |
| 10 Parcerias e compras públicas | R12.1, R12.2 |
| 11 Retenção | R12.3 |
| 12 Resultados | R13 |
