# Homologação — Radar 2.2

**Nada homologado, em staging ou real.** Nenhum provedor foi chamado.

Registro comum a todos os roteiros: data 26/12/2026; SHA b590ec2 (H26 e evidências novas: 9afec09 e seguintes); ambiente local (Windows, Node 24.19, PGlite, provedores simulados); versão de API chamada: nenhuma; responsável pela execução: agente de desenvolvimento; reteste: nenhum. Evidência: `npm run typecheck`, `lint`, `build` passam e `npm test` tem 801 aprovados, 2 pulados, 1 `todo`; os arquivos citados são de `tests/`.

Status: **SIMULADO** = só o teste local citado; não cobre tudo o que o roteiro pede. **BLOQUEADO EXTERNO** = não há como executar sem ação do dono ou do provedor. **não executado**.

| # | Roteiro (resultado esperado) | Status | Observado / evidência | Bloqueio e ação (responsável) |
|---|---|---|---|---|
| H01 | Login, convite, recuperação, isolamento | SIMULADO | `rls-matrix`, `password`, `password-pkce` passam; e-mail de recuperação não enviado | SMTP e Preview (dono) |
| H02 | Backup, restauração, Preview | BLOQUEADO EXTERNO | nada executado; ver `BACKUP_RESTORE.md` | segundo Supabase e plano (dono) |
| H03 | Pesquisa real, custo, dedupe, cota | SIMULADO | `research`, `search-quota`: cota atômica; bloqueia sem `research_runs` | chave Anthropic (dono) |
| H04 | Fonte sugerida → aprovação → sinal → CRM | SIMULADO | `sources-recheck`, `intel` | chave e fontes permitidas (dono) |
| H05 | Ciclo do diretor, paralelo, pausa | SIMULADO | `orchestration`, `agents` | ligar agentes (dono) |
| H06 | Quotas, lease, revogação, emergência | SIMULADO | `email-quota`, `search-quota`, `pause`, `whatsapp` | decidir o WhatsApp agendado na pausa (dono) |
| H07 | Enriquecimento de 30–50 empresas | BLOQUEADO EXTERNO | só `enrichment`, `contacts` com dados fictícios; precisão não medida | amostra autorizada (dono) |
| H08 | Score, SLA e alerta recebido | SIMULADO | `scoring`, `alerts` (provedor imitado) | Resend e destinatário (dono) |
| H09 | E-mail: envio, bounce, opt-out, quota | SIMULADO | `email`, `email-quota`, `cadence`, `email-conversation`, `contact-channels` | domínio, DNS, Resend (dono) |
| H10 | WhatsApp oficial | SIMULADO | `whatsapp`, `attendance-reply` | app e número Meta (dono) |
| H11 | Webchat: segurança, limites, handoff | SIMULADO | `webchat` | publicar e ligar (dono) |
| H12 | Cotação e proposta até arte/pedido | SIMULADO | `proposal-auto`, `sales`, `attendance`, `production` | catálogo real e WhatsApp (dono) |
| H13 | Leads e atribuição até venda | SIMULADO | `ad-leads`, `site`, `marketing`, `…delta22` | contas de anúncio (dono) |
| H14 | Ads: leitura, pausa, verba, revogação | SIMULADO | `ads-adapter`, `…delta22` (teto mensal) | contas e campanha de teste (dono) |
| H15 | Conversões autorizadas | SIMULADO | `ads`, `maintenance` | autorização e contas (dono) |
| H16 | Estúdio texto, imagem, vídeo | SIMULADO | `studio`, `…delta22` | chaves e migração 0025 (dono) |
| H17 | Parceiros com evidência | SIMULADO | `partnerships`, `delta12` | chave Anthropic (dono) |
| H18 | PNCP: editais, PCA, atas, contratos | SIMULADO | `pncp*`, `tenders`, com respostas imitadas | não depende de chave; exige agente ligado no app publicado (dono) |
| H19 | Retenção sem duplo envio | SIMULADO | `retention`, `reactivation`, `aprendizado-dedupe-concorrencia` | histórico real e WhatsApp (dono) |
| H20 | Concorrência com mudança verificável | SIMULADO | `aprendizado-dedupe-concorrencia`, `radar22-lacunas` | observações reais (dono) |
| H21 | Experimento, simulador, versão, rollback | SIMULADO | `learning`, `aprendizado-dedupe-concorrencia` | amostra real; aplicar em staging (dono) |
| H22 | Exportar, corrigir, anonimizar, expurgar | SIMULADO | `privacy-purge`, `operations`; storage imitado | Preview (dono) |
| H23 | RLS, Auth, Storage, SSRF, XSS, injeção, replay | SIMULADO | `rls-matrix`, `guards`, `webchat`, `radar`; Storage e Auth reais não testados | Preview (dono) |
| H24 | Escala, concorrência, restart, 429 | SIMULADO | `volume` local (abaixo); falha de rede e restart não exercitados em volume | staging (dono) |
| H25 | Heartbeat, cron, health, alerta externo | SIMULADO | `operations`, `alerts` | cron e monitor no ambiente publicado (dono) |
| H26 | UX desktop, celular, teclado, papéis | SIMULADO | `npm run test:ui`: telas em 1280 e 375, axe, foco por teclado, formulários felizes e de erro e um papel sem acesso, só com Supabase falso; leitor de tela e aparelho real não testados | Preview (dono) |
| H27 | Fluxo comercial integral | não executado | só partes isoladas | depende de H03–H13 |
| H28 | Smoke de produção do 2.2 | não executado | 2.2 não publicado | autorização de publicação (dono) |

## Verificador de tela (não é homologação)
`npm run test:ui` (job `navegador` do CI) reprova em: status de erro, tela de erro, exceção JS, erro de console ou do servidor, consulta recusada pelo banco falso, rolagem horizontal, violação de acessibilidade séria ou crítica, foco invisível e formulário principal com resultado diferente do esperado. Exceções e motivos ficam em `EXCEPTIONS` (`tests/ui/crawl.ts`). O banco falso não é o PostgREST nem valida senha.

O `todo` de `tests/e2e` (celular e computador) continua pendente de propósito: exige o app no ar com um Supabase de teste.

## H24: volume local (não representa o Supabase)
`VOLUME=1`, duas operações com 5.000 leads e 5.000 jobs cada, PGlite em um processo, sem concorrência real. Sem meta de desempenho.

| Operação | n | p50 | p95 |
|---|---|---|---|
| funil, 50 por pontuação | 50 | 8,5 ms | 15,0 ms |
| contagem de oportunidades | 50 | 3,7 ms | 6,0 ms |
| `claim_jobs(1)` (sem repetição) | 500 | 16,1 ms | 22,8 ms |
| prévia do expurgo de webhooks | 3 | 156 ms | 176 ms |

Os 16 roteiros do 2.1 ([HOMOLOGACAO 2.1](../radar-2.1/HOMOLOGACAO.md)) continuam pendentes; estão contidos em H01–H28.
