# Continuação

| Item | Valor |
|---|---|
| Repositório / branch | este worktree; branch `simplificacao-radar-4.0` (local, derivada de `radar-4.0`), sem push |
| Commits da simplificação | `8ab1e46` (remove os 15 módulos), trimagens até `737ffce`/`dbad84f`/`8f05272`/`1dd9876`, e `6b03da7` (migração 0065). `git log` manda |
| Base | `f5b5f48` (produção 3.7) |
| Última suíte completa | Tarefa 7: lint, typecheck, testes, build e `npm run test:ui` verdes. Tarefa 8: 840 aprovados, 1 pulado, 77 arquivos. Depois disso só a documentação foi alterada (lint e typecheck rodados). Contagem de telas do verificador não reconferida depois do corte |
| Banco | produção até 0059; 0060 a 0064 não aplicadas; **0065 escrita e não aplicada** |

## Simplificação (28/12/2026)

O Radar ficou com: CRM, radar de eventos, WhatsApp e cadência D0/D3/D7, orçamento, venda, produção e financeiro, anúncios só com conexão, leitura de métricas e funil, marketing sem recomendação de mídia, privacidade/LGPD e relatórios. Design: [spec](../superpowers/specs/2026-12-28-simplificacao-radar-design.md). Plano e tarefas: [plano](../superpowers/plans/2026-12-28-simplificacao-radar.md).

**Removido nas Tarefas 1 a 7** (código, telas e testes):
- Módulos inteiros: diretor, reputação, conectores Google, sazonal, processos, Skills, estúdio, aprendizado, atendimento, reuniões (`src/lib/crm/confirmed.ts` permanece), site público, licitações, parceiros e reativação.
- Trimados: `quality` (só o que fica em uso), `intel` (perdeu calendário e concorrentes), `ads` (perdeu a recomendação de mídia, o agente `traffic` e `/anuncios/recomendacoes`; decisão do dono), `marketing` (perdeu o agente de tráfego), `relatorios` (perdeu a seção do diretor e três arquivos de estatística) e `catalogo` (perdeu a sincronização com Google Sheets).
- `carteira` virou tela descontinuada ("Esta seção foi descontinuada.").
- Ferramentas do agente removidas: `ads.change`, `calendar.read`, `competitors.save` e toda a família `traffic`. `requestApproval` saiu do `AgentContext`. `agents/approvals.ts` permanece, porque a purga da LGPD ainda aprova por ele.
- `director_reports` não recebe mais gravação. O plano e o risco do agente diretor continuam no retorno e em `agent_tasks.output`.
- Links mortos saíram do menu e de cerca de dez arquivos: `/atendimento`, `/comando`, `/estudio`, `/site`, `/reativacao/importar`, `/configuracoes/conexoes/google`, `/configuracoes/qualidade`, `/anuncios/autorizacoes` e `/parceiros`.
- Rotas públicas `s`, `p` e `arte` não existem mais em `src/app`.
- Scripts: `scripts/e2e-flow.ts` e `scripts/e2e-security.ts` foram apagados, porque o cenário dependia do ponto de entrada comercial público removido. `scripts/e2e.ts` ficou com o cenário `radar` e `campanhas` (em `scripts/e2e-modules.ts`).

**Correção de bug encontrada no caminho:** a prévia da anonimização (`/configuracoes/privacidade/{id}?previa=1`) dava 400, porque `privacy/service.ts` selecionava a coluna `id` de `reactivation_drafts`, que tem chave primária composta. Corrigido com `select("id:company_id")`.

**Migração 0065 (escrita, não aplicada).** Remove 33 tabelas e 3 funções órfãs dos módulos cortados. Só é aplicada com pedido explícito do dono. Antes de aplicar em produção:
1. Contar as linhas de cada tabela da 0065 no Supabase real. Se alguma tiver linha, parar e levar a decisão ao dono.
2. Corrigir `tests/ui/seed.ts` (ver pendências).
3. Aplicar em staging, quando houver, ou em produção só com pedido do dono.

## Pendências desta simplificação

1. **`tests/ui/seed.ts` quebra com a 0065.** O fixture do verificador de telas ainda insere linhas em 11 tabelas que a 0065 remove: `ad_recommendations`, `ad_search_terms`, `competitor_observations`, `competitors`, `director_reports`, `experiments`, `landing_pages`, `partnership_referrals`, `partnerships`, `public_tenders` e `strategy_changes`. Hoje é inofensivo, porque a 0065 não foi aplicada. Corrigir antes do dia em que ela for aplicada.
2. **Coluna órfã em `social_deliveries.reply_id`.** A 0060 criou a FK `reply_id` para `feedback_replies`. O `drop table ... cascade` da 0065 remove essa FK e deixa a coluna sem referência. Não quebra nada, mas sobra. Limpar numa etapa futura. A regra `publication_id` ou `reply_id` (exatamente um) continua valendo.
3. **Cobertura manual perdida.** Sem `e2e-flow` e `e2e-security`, não há roteiro manual local para: fluxo comercial completo, páginas públicas de proposta, arte, produção e financeiro, e isolamento e papéis. Os testes automatizados das funções que continuam existentes seguem intactos. Refazer o roteiro exigiria funcionalidade nova, não só remoção. `docs/radar-2.0/SEGURANCA.md` ainda cita os scripts apagados (documento histórico).
4. **Flags sem efeito.** Não são mais lidas pelo código: `ALLOW_LIVE_CONVERSIONS`, `ALLOW_LIVE_REVIEW_REPLIES`, `ALLOW_LIVE_GOOGLE_WRITES`, `STUDIO_IMAGE_DAILY_LIMIT` e `META_LEADS_VERIFY_TOKEN`. Ainda aparecem só como aviso em `setup/providers.ts`: `ALLOW_LIVE_ADS`, `ALLOW_LIVE_MEDIA`, `OPENAI_IMAGE_MODEL`, `VIDEO_PROVIDER` e `RUNWAYML_API_SECRET`. Decidir se somem da tela de setup.
5. **`CLAUDE.md` (não alterado nesta tarefa).** Seu bloco de estado e a lista de rotas `s`, `p` e `arte` estão desatualizados. Atualização manual do dono.
6. **Pendências anteriores que continuam valendo:** cálculo de impostos (07); anexos e escolha de thread em rascunho, se o fluxo voltar; vincular campanha externa; cota por conta; pós-execução consultar provedor (se voltar); LinkedIn, vídeo e carrossel por API; agregação de logs; estados de conexão da seção 10; orientação editável de `signal_read`.
7. **Parada de emergência sem tela.** `src/modules/maintenance/{emergency,pause,resume}.ts` continuam intactos e o worker e os envios ainda respeitam a tabela `emergency_stops`. A única tela que gravava essa tabela era `/comando` (`applyEmergency` em `comando/actions.ts`), removida no corte. Hoje nada grava a parada. Decidir se devolve uma tela de parada (em `/configuracoes/saude` ou outra) ou se a parada fica só operacional.

## Próximos passos (antes da simplificação; ver a seção acima para o que mudou)
1. Código: as pendências acima.
2. Recontar 69 requisitos e subrequisitos 3.0 (precisa do prompt 3.0).
3. Dono: [ATIVACAO](ATIVACAO.md). Depois N2 → N3 → N4 conforme [HOMOLOGACAO](HOMOLOGACAO.md).

Índice: [EXECUCAO](EXECUCAO.md) · [MATRIZ_FUNCIONAL](MATRIZ_FUNCIONAL.md) · [CONFORMIDADE](CONFORMIDADE.md) · [REGULARIZACAO_2.2](REGULARIZACAO_2.2.md) · [HOMOLOGACAO](HOMOLOGACAO.md) · [INTEGRACOES](INTEGRACOES.md) · [ARQUITETURA](ARQUITETURA_AI_WORKFORCE.md) · [SKILLS_PROCESSOS](SKILLS_PROCESSOS.md) · [SEGURANCA](SEGURANCA_PRIVACIDADE.md) · [MIGRACOES](MIGRACOES.md) · [METRICAS](METRICAS_RECEITA.md) · [OPERACAO](OPERACAO.md) · [ATIVACAO](ATIVACAO.md) · [PILOTO](PILOTO_COMERCIAL.md) · [RELEASE_NOTES](RELEASE_NOTES.md)
