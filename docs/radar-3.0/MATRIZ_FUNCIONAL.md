# Matriz funcional — Radar 3.0 (reconciliação dos 69 requisitos da 2.2, 26/12/2026)

Base: branch `radar-3.0` em f873e6d, comparada com `main` (8e7bec6). O `src` estava sendo alterado em paralelo (correções de segurança, fora deste retrato). Substitui, para esta branch, a [matriz 2.2](../radar-2.2/MATRIZ_FUNCIONAL.md). Contexto: [regularização](REGULARIZACAO_2.2.md).

**Como ler.** S = sim, P = parcial, N = não. **Código** implementado; **Integrado** ligado ao fluxo na branch; **Teste local** existe teste (PGlite e provedores simulados) que cobre o item. A verificação foi por localização de código e testes: **a suíte não foi rodada de novo** aqui e não é auditoria linha a linha. **Staging** e **Real** são N em tudo. Responsável: C código, D dono, P provedor. Evidência: código em `src/modules/<nome>.ts` (salvo caminho completo); `t:` = `tests/<nome>.test.ts` (nomes com `ui/` são arquivos em `tests/ui/`).

**Produção:** a `0025` está aplicada. As `0026`–`0040` não constam como aplicadas (segundo os registros do projeto, não conferido aqui) e a `radar-3.0` não foi publicada: "Integrado S" não quer dizer em uso.

## Contagem (69 linhas, calculada por script)
| Coluna | S | P | N |
|---|---|---|---|
| Código | 50 | 14 | 5 |
| Integrado | 60 | 2 | 7 |
| Teste local | 55 | 7 | 7 |
| Staging | 0 | 0 | 69 |
| Real | 0 | 0 | 69 |

## Requisitos
| ID | Requisito | Código | Integrado | Teste local | Staging | Real | Evidência | O que falta (quem) |
|---|---|---|---|---|---|---|---|---|
| R05.1 | Pesquisa web com fonte citada | S | S | S | N | N | `intel/research`, `intel/web-search` · t: `research` | D: chave Anthropic |
| R05.2 | Descoberta recorrente e fontes sugeridas | S | S | S | N | N | `intel/sources` · t: `sources-recheck` | D: chave; custo por busca |
| R05.3 | Aprovar, rejeitar, desativar fonte | S | S | S | N | N | `intel/sources` · t: `sources-recheck` | — |
| R05.4 | Reconsulta por idade; removido, adiado, cancelado | S | S | S | N | N | `intel/recheck` · t: `sources-recheck` | D: fontes reais |
| R05.5 | Extração com fato x inferência; sinal para revisão | P | S | S | N | N | `signals/ai-read`, `signals/signal`, `intel/extract` · t: `signals`, `signals-ai`, `intel` | C: extração varia por fonte |
| R05.6 | Deduplicação e revisão de correspondências | S | S | S | N | N | `radar/match`, `radar/ingest` · t: `radar`, `sources-recheck` | — |
| R05.7 | Segurança de URL (SSRF, robots, limites) | S | S | S | N | N | `radar/net`, `radar/robots` · t: `radar`, `guards` | D: revisar no ambiente publicado |
| R05.8 | Cota diária e mensal atômica, antes da API | S | S | S | N | N | `intel/quota` · t: `search-quota` | — |
| R05.9 | Diretor aciona descoberta e pesquisa | S | S | S | N | N | `intel/agent` · t: `intel` | D: ligar agentes |
| R06.1 | Enriquecimento com evidência por campo | P | S | S | N | N | `contacts/agent`, `companies/profile` · t: `enrichment`, `contacts` | D: amostra de 30–50 |
| R06.2 | Normalização, dedupe e fila de qualidade | P | S | S | N | N | `contacts/validate`, `contacts/review` · t: `contacts`, `enrichment` | D: precisão não medida |
| R06.3 | Adapter de provedor B2B autorizado (opcional) | N | N | N | N | N | — | D: contrato; C depois |
| R07.1 | Ciclo do diretor em DAG, paralelo, retomada | S | S | S | N | N | `agents/runtime`, `agents/cycle` · t: `orchestration`, `agents` | D: ligar agentes |
| R07.2 | Agenda por fuso, dias úteis, janela | S | S | S | N | N | `agents/plan`, `scoring/sla` · t: `orchestration`, `scoring` | — |
| R07.3 | Pausa geral e revogação impedem efeitos | S | S | S | N | N | `maintenance/pause`, `maintenance/emergency` · t: `pause`, `emergency` | D: aplicar 0026; o WhatsApp agendado à mão é retido pela pausa de emergência, não pela geral |
| R07.4 | Quotas de IA, pesquisa, mídia, e-mail, WhatsApp | S | S | S | N | N | `agents/budget`, `intel/quota`, `studio/media-quota`, `cadence/send` · t: `search-quota`, `email-quota`, `radar22-lacunas` | D: limites |
| R07.5 | Score explicável e SLA com feriados | S | S | S | N | N | `scoring/score`, `scoring/sla` · t: `scoring` | D: dados reais |
| R07.6 | Alerta externo por e-mail, com preferências e dedupe | S | S | S | N | N | `alerts/send`, `alerts/settings` · t: `alerts` | D: Resend e destinatário |
| R07.7 | Alerta por push web | N | N | N | N | N | — | C: opcional; e-mail atende o "e/ou" |
| R07.8 | Painéis /comando e /hoje | S | S | P | N | N | `director/briefing` · t: `director` | C: verificador de tela não rodado nas telas do 3.0; D: Preview |
| R08.1 | E-mail de relacionamento, webhook, descadastro | S | S | S | N | N | `cadence/send`, `cadence/provider` · t: `email` | D: domínio e DNS |
| R08.2 | Limite diário e por endereço atômico | S | S | S | N | N | `cadence/send` · t: `email-quota` | — |
| R08.3 | Cadências com prévia, janela e parada | S | S | S | N | N | `cadence/service`, `cadence/rules` · t: `cadence` | — |
| R08.4 | Provedor de prospecção fria | N | N | N | N | N | — | D/P: Resend proíbe; segue manual |
| R08.5 | WhatsApp oficial: templates, janela, opt-out | S | S | S | N | N | `whatsapp/send`, `whatsapp/webhook` · t: `whatsapp` | D: app Meta |
| R08.6 | Métricas por canal (preparado a ganho, custo) | S | S | P | N | N | `marketing/contact-channels` · t: `contact-channels` | C: custo é o mensal informado, sem rateio |
| R09.1 | Webchat no site com aviso, limites e handoff | S | S | S | N | N | `attendance/webchat` · t: `webchat` | D: ligar; C: rotação do token |
| R09.2 | Atendimento omnicanal num núcleo só | S | S | S | N | N | `attendance/service`, `attendance/email` · t: `email-conversation` | D: caixa de recebimento no Resend |
| R09.3 | Qualificação e catálogo sem inventar preço | S | S | S | N | N | `attendance/rules`, `attendance/reply` · t: `attendance`, `attendance-proposals` | D: catálogo real |
| R09.4 | Cotação versionada com margem e aprovação | S | S | S | N | N | `sales/quoting`, `sales/pricing` · t: `sales`, `margin` | D: custos, margem, aplicar 0031; C: pisos por quantidade/segmento |
| R09.5 | Envio automático de proposta validada | S | S | S | N | N | `sales/proposal-send`, `sales/proposal-check` · t: `proposal-auto`, `attendance-proposals` | D: ligar canal |
| R09.6 | Proposta pública: aceitar, recusar, revisar | S | S | S | N | N | `sales/proposal-public`, `sales/proposal-link` · t: `attendance-proposals`, `proposal-auto` | D: aplicar 0035 |
| R09.7 | Arte, pedido, produção, handoff | S | S | S | N | N | `production/flow`, `sales/art` · t: `production`, `sales` | — |
| R10.1 | OAuth e contas Google/Meta por operação | S | S | P | N | N | `ads/oauth`, `ads/connections` · t: `ads` | D/P: apps, token, conta |
| R10.2 | Pausa, reativação, verba com autorização e conferência | S | S | S | N | N | `ads/adapter`, `ads/executor`, `ads/reservation` · t: `ads-adapter`, `ads-concorrencia` | D: aplicar 0027 (sem ela toda mudança fica bloqueada, até pausar); campanha de teste |
| R10.3 | Teto mensal por autorização | S | S | S | N | N | `ads/executor` · t: `ads-marketing-studio-delta22`, `ads-concorrencia` | C: depende de métricas importadas |
| R10.4 | Landing pages por intenção | S | S | S | N | N | `site/landing`, `site/variant` · t: `landing`, `site` | D: fotos, produtos, publicar; aplicar 0038 |
| R10.5 | Leads de site, Google e Meta sem duplicar | S | S | S | N | N | `ads/lead-intake`, `ads/leads` · t: `ad-leads` | D: contas |
| R10.6 | Atribuição primeira/última e denominadores | S | S | S | N | N | `marketing/attribution`, `marketing/report` · t: `ads-marketing-studio-delta22`, `marketing` | D: dados reais |
| R10.7 | Conversões autorizadas e idempotentes | S | S | S | N | N | `ads/conversions`, `ads/send` · t: `ads`, `maintenance` | D: autorização |
| R11.1 | Texto e imagem com aprovação e custo | S | S | S | N | N | `studio/service`, `studio/image` · t: `studio` | D: chave OpenAI |
| R11.2 | Vídeo com download seguro e sem gerar em dobro | S | S | S | N | N | `studio/video` · t: `studio`, `ads-marketing-studio-delta22` | D: chave Runway |
| R11.3 | Armazenamento privado aceitando MP4 | S | S | S | N | N | `supabase/migrations/0025_studio_video_mime.sql` · t: `ads-marketing-studio-delta22` | D: testar upload real de MP4 (0025 já aplicada em produção) |
| R12.1 | Parcerias com evidência e comissão | S | S | S | N | N | `partnerships/service`, `partnerships/discovery` · t: `partnerships`, `delta12` | D: regras; chave |
| R12.2 | PNCP: editais, PCA, atas, contratos | P | S | S | N | N | `signals/pncp`, `tenders/extras` · t: `pncp`, `pncp-jobs`, `pncp-extras`, `tenders` | C: PCA só de órgãos acompanhados |
| R12.3 | Retenção e reativação sem duplo envio | S | S | S | N | N | `retention/service`, `reactivation/queue` · t: `retention`, `reactivation` | D: histórico de pedidos |
| R12.4 | Concorrência: histórico, mudança, recomendação | S | S | S | N | N | `intel/competitors`, `intel/competitor-watch` · t: `aprendizado-dedupe-concorrencia`, `radar22-lacunas` | D: fontes permitidas |
| R13.1 | Relatórios com denominador, amostra e ausentes | P | S | S | N | N | `reports/metrics`, `learning/report` · t: `reports`, `learning` | C: agentes só no total, sem recorte por agente |
| R13.2 | Versões aprovadas, comparação e restauração | P | S | S | N | N | `learning/texts`, `learning/diff` · t: `learning-versions` | C: signal_read, site_profile e competitor_extract sem orientação editável |
| R13.3 | Experimentos A/B com limites e parada | S | S | S | N | N | `learning/experiments` · t: `aprendizado-dedupe-concorrencia`, `learning` | D: amostra real |
| R13.4 | Simulador offline com sensibilidade | S | S | S | N | N | `learning/stats`, `reports/goal` · t: `learning`, `goal` | — |
| R13.5 | Plano semanal do analista | P | S | P | N | N | `learning/agent`, `director/review` · t: `learning`, `director` | C: conferir com dados reais |
| R13.6 | Avaliação da qualidade da IA em casos de teste | P | P | S | N | N | `ai/evals` · t: `ai-eval` | D: chave para medir o modelo (só simulador) |
| R14.1 | Staging/Preview isolado | N | N | N | N | N | — | D: segundo Supabase |
| R14.2 | Backup verificado, restore, RPO/RTO | N | N | N | N | N | `docs/radar-2.2/BACKUP_RESTORE.md` | D: executar (só há proposta) |
| R14.3 | LGPD: exportar, corrigir, anonimizar | P | S | S | N | N | `privacy/service` · t: `privacy-purge`, `privacy-subject` | C: prévia da anonimização |
| R14.4 | Expurgo por categoria com prévia e aprovação | S | S | S | N | N | `privacy/retention` · t: `privacy-purge` | D: prazos |
| R14.5 | Carteira protegida configurável | S | S | S | N | N | `supabase/migrations/0028_privacy_wallet.sql`, `src/app/(app)/configuracoes/carteira/page.tsx` · t: `wallet-block` | D: aplicar 0028 e decidir se liga (desligada por padrão) |
| R14.6 | RLS e papéis, teste cruzado | S | S | S | N | N | `supabase/migrations/0020_tighten_permissions.sql` · t: `rls-matrix` | D: conferir em produção; C: revisar 3 funções SECURITY DEFINER |
| R14.7 | Logs com correlação e monitor externo | P | P | N | N | N | `.github/workflows/monitor.yml`, `src/modules/health/service.ts` | C: agregação de logs; D: levar monitor a main e testar alerta |
| R14.8 | Saúde, heartbeat, fila | S | S | S | N | N | `health/service`, `maintenance/jobs` · t: `operations`, `maintenance` | D: observar cron |
| R14.9 | Volume multitenant em staging | P | N | P | N | N | — · t: `volume` | D: Preview; só volume local |
| R15.1 | Estados, filtros, paginação, links origem–venda | P | S | P | N | N | `src/app/(app)/funil/page.tsx` · t: `ui/crawl.ts` | C: revisão tela a tela |
| R15.2 | Acessibilidade e desktop/celular | P | S | S | N | N | `tests/ui/a11y.ts` · t: `ui/a11y.ts` | C/D: telas novas, leitor de tela e aparelho real não testados |
| R15.3 | E2E de navegador que falha no CI | S | S | S | N | N | `.github/workflows/ci.yml` · t: `ui/flows.ts` | D: Preview; CI passou em main 8e7bec6, não no radar-3.0 |
| R15.4 | Configuração guiada por provedor | S | S | S | N | N | `setup/providers` · t: `setup-providers` | C: resultado do teste não fica gravado; D: chamada real |
| R18.1 | CI com lint, typecheck, teste, build | S | S | N | N | N | `.github/workflows/ci.yml` | D: rodar no radar-3.0 (passou em main 8e7bec6, run 51911522804) |
| R18.2 | Migrações validadas em cópia do esquema | P | N | P | N | N | `tests/db-harness.ts` · t: `db` | D: staging (PGlite aplica do zero) |
| R04.1 | Travas ALLOW_LIVE_* e autorização por operação | S | S | S | N | N | `ads/gate`, `maintenance/emergency` · t: `guards`, `emergency` | — |

## Roteiros H01–H28
Status copiado da [homologação 2.2](../radar-2.2/HOMOLOGACAO.md): nenhum foi elevado. SIMULADO é só teste local.

| # | Roteiro | Status | Observação / o que falta |
|---|---|---|---|
| H01 | Login, convite, recuperação, isolamento | SIMULADO | SMTP e Preview (dono) |
| H02 | Backup, restauração, Preview | BLOQUEADO EXTERNO | sem mudança; 0025 conferida como aplicada |
| H03 | Pesquisa real, custo, dedupe, cota | SIMULADO | chave Anthropic (dono) |
| H04 | Fonte sugerida → aprovação → sinal → CRM | SIMULADO | chave e fontes permitidas (dono) |
| H05 | Ciclo do diretor, paralelo, pausa | SIMULADO | novos testes locais: `director`; ligar agentes (dono) |
| H06 | Quotas, lease, revogação, emergência | SIMULADO | novo teste local `emergency` cobre o WhatsApp agendado à mão; falta aplicar 0026 (D) |
| H07 | Enriquecimento de 30–50 empresas | BLOQUEADO EXTERNO | amostra autorizada (D) |
| H08 | Score, SLA e alerta recebido | SIMULADO | Resend e destinatário (dono) |
| H09 | E-mail: envio, bounce, opt-out, quota | SIMULADO | novos testes locais: `emergency`, `quality`; domínio, DNS, Resend (dono) |
| H10 | WhatsApp oficial | SIMULADO | novos testes locais: `emergency`, `quality`; app e número Meta (dono) |
| H11 | Webchat: segurança, limites, handoff | SIMULADO | publicar e ligar (dono) |
| H12 | Cotação e proposta até arte/pedido | SIMULADO | novos testes locais: `attendance-proposals`, `margin`; catálogo real e WhatsApp (dono) |
| H13 | Leads e atribuição até venda | SIMULADO | novos testes locais: `traffic-funnel`, `landing`; contas de anúncio (dono) |
| H14 | Ads: leitura, pausa, verba, revogação | SIMULADO | novo `ads-concorrencia`; aplicar 0027; contas e campanha de teste (D) |
| H15 | Conversões autorizadas | SIMULADO | autorização e contas (dono) |
| H16 | Estúdio texto, imagem, vídeo | SIMULADO | 0025 já aplicada; faltam chaves e upload real (D) |
| H17 | Parceiros com evidência | SIMULADO | chave Anthropic (dono) |
| H18 | PNCP: editais, PCA, atas, contratos | SIMULADO | exige agente ligado no app publicado (D) |
| H19 | Retenção sem duplo envio | SIMULADO | histórico real e WhatsApp (dono) |
| H20 | Concorrência com mudança verificável | SIMULADO | observações reais (dono) |
| H21 | Experimento, simulador, versão, rollback | SIMULADO | amostra real; staging (D) |
| H22 | Exportar, corrigir, anonimizar, expurgar | SIMULADO | novos testes locais: `privacy-subject`; Preview (dono) |
| H23 | RLS, Auth, Storage, SSRF, XSS, injeção, replay | SIMULADO | Preview (dono) |
| H24 | Escala, concorrência, restart, 429 | SIMULADO | staging (dono) |
| H25 | Heartbeat, cron, health, alerta externo | SIMULADO | monitor em `monitor.yml` (só age em `main`); cron e monitor no ambiente publicado (dono) |
| H26 | UX desktop, celular, teclado, papéis | SIMULADO | telas novas do 3.0 não abertas; Preview (D) |
| H27 | Fluxo comercial integral | não executado | partes locais em `e2e/roteiros` (roteiros 3 e 4, simulados); depende de H03–H13 |
| H28 | Smoke de produção do 2.2 | não executado | smoke não executado; publicação não conferida aqui (D) |

## Melhorias R3-01 a R3-18
Todas têm código e teste local na branch; nenhuma em staging ou real. Ter código não significa escopo completo. As limitações de R3-01, 02, 12, 13 e 15 estão na [continuação](CONTINUACAO.md), cuja lista de "não iniciados" (R3-03 a 11, 14 e 16 a 18) está desatualizada, e a ressalva de R3-13 sobre link e aceite foi tratada no commit 7e66548 e na revisão df85888. A revisão cruzada independente das áreas de dinheiro, envio e acesso não é coberta por esta matriz.

| ID | Tema | Arquivos principais | Teste (`tests/*.test.ts`) | Migração |
|---|---|---|---|---|
| R3-01 | Skills versionadas | `src/modules/skills/service.ts`, `src/modules/skills/catalog.ts` | `skills` | 0029 |
| R3-02 | Diretor comercial proativo | `src/modules/director/briefing.ts`, `src/modules/director/agent.ts` | `director` | 0032 |
| R3-03 | Funil de anúncios até o pedido | `src/modules/ads/funnel.ts`, `src/modules/ads/analysis.ts` | `traffic-funnel` | 0038 |
| R3-04 | Marketing interno | `src/modules/marketing/editorial.ts`, `src/modules/marketing/publications.ts` | `marketing-reputation` | 0040 |
| R3-05 | Landing pages com versões | `src/modules/site/landing.ts`, `src/modules/site/variant.ts` | `landing`, `site-proxy` | 0038 |
| R3-06 | Atendimento | `src/modules/attendance/reply.ts`, `src/modules/attendance/rules.ts` | `attendance-proposals` | 0035 |
| R3-07 | Propostas com margem e validade | `src/modules/sales/proposal-link.ts`, `src/modules/sales/proposal-public.ts` | `attendance-proposals`, `proposal-auto` | 0035 |
| R3-08 | Consultor de kits | `src/modules/kits/configure.ts`, `src/modules/kits/recommendations.ts` | `kits-config` | 0036 |
| R3-09 | Dossiê e memória da empresa | `src/modules/companies/memory.ts` | `memory` | 0036 |
| R3-10 | Conectores Google e importação | `src/modules/connectors/google.ts`, `src/modules/connectors/service.ts` | `connectors` | 0039 |
| R3-11 | Reuniões para execução | `src/modules/meetings/service.ts`, `src/modules/meetings/extract.ts` | `meetings` | 0039 |
| R3-12 | Meta, funil e pedidos válidos | `src/modules/reports/goal.ts`, `src/modules/reports/sales.ts` | `goal` | 0030 |
| R3-13 | Margem | `src/modules/sales/pricing.ts`, `src/modules/sales/quoting.ts` | `margin` | 0031 |
| R3-14 | Campanhas sazonais | `src/modules/seasonal/service.ts`, `src/modules/seasonal/dates.ts` | `seasonal` | 0037 |
| R3-15 | Fiscal de qualidade | `src/modules/quality/preflight.ts`, `src/modules/quality/rules.ts` | `quality` | 0033 |
| R3-16 | Reputação | `src/modules/reputation/service.ts`, `src/modules/reputation/rules.ts` | `marketing-reputation` | 0040 |
| R3-17 | Materiais de captação | `src/modules/materials/service.ts`, `src/modules/materials/capture.ts` | `materials` | 0037 |
| R3-18 | Central de processos | `src/modules/processes/service.ts`, `src/modules/processes/catalog.ts` | `processes` | 0034 |
