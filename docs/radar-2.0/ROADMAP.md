# Roteiro: Radar 2.0

> **Atualização 26/12/2026:** documento histórico, com trechos superados. PCA, atas e contratos já têm código. Pendências atuais em `../radar-2.1/CONTINUACAO.md`.

Branch `radar-2.0` (local). `main` publica em produção; não enviar sem autorização.

## Situação em 25/12/2026

| Frente | Situação |
|---|---|
| Fundação: migrações 0011 a 0015, RLS em PGlite, runtime dos agentes, aprovações, orçamento de IA, roteamento de modelos | Implementado (commits até `176d645`). **Aplicadas no Supabase.** |
| Fases 1 a 12 | Implementadas com testes locais (commits `83bf7b3` a `586b768`). Nenhuma homologada. Estado por fase em `HOMOLOGACAO.md`, seção 2. |
| Auditoria de segurança e correções | Feito (`331a811`): Radar IA só gestão dispara agente; autoria protegida no banco (0019). |
| Testes de ponta a ponta (roteiros 1 a 14) | Feito (`673c979`), em PGlite com simulação de rede. Roteiro 15 (telas) não executado. |
| Verificação | 44 arquivos de teste, 474 passaram, 1 todo. Lint e typecheck sem erro. Build não reexecutado nesta documentação. |
| Documentação do 2.0 | `ARQUITETURA.md`, `AGENTES.md`, `INTEGRACOES.md`, `SEGURANCA.md`, `OPERACAO.md`, `HOMOLOGACAO.md`, `INVENTARIO.md`, `ROADMAP.md`. |

No Supabase: 0011 a 0019 aplicadas. O Radar 2.0 foi publicado no `main` em 26/12/2026 e está no ar; segue sem homologação com os serviços reais.

## Bloqueios externos

Estes itens dependem de credencial, aprovação, contrato ou dado que não está no repositório. Não bloqueiam o código, mas bloqueiam a homologação.

- WhatsApp Cloud API: aplicativo, número, modelos aprovados e teste ao vivo.
- Meta: app, App Review para contas de terceiros, teste de campanha e de conversões.
- Google Ads: nível de acesso e developer token (ver `INTEGRACOES.md`, 3.2).
- OpenAI e Anthropic: chave, cobrança e teste real.
- Dados comerciais da Ageu: catálogo, custos, prazos, margem mínima, política. Não inventar.
- Provedores pagos de enriquecimento: avaliação de cobertura, licença e custo, com aprovação.
- Domínio, DNS, SMTP e URLs de autenticação do Supabase.

## Próximos passos (em ordem)

1. **Decisões do dono** (`HOMOLOGACAO.md`, seção 6): alcance da pausa geral; contas protegidas; estado da migração 0008 no Supabase.
2. **Backup verificável** do Supabase e conferência das migrações já aplicadas (`OPERACAO.md`, seção 4).
3. **(Feito) Aplicar 0013 a 0019** em ordem, com a checagem de duplicidade antes da 0016 (`OPERACAO.md`, seção 4, passos 5 a 7). Autorização.
4. **Publicar** após autorização: variáveis de ambiente, merge para `main`, verificações pós-deploy (`OPERACAO.md`, seção 4).
5. **Testar as telas no navegador**, em celular e computador, com o roteiro 15. Corrigir erros visuais, de JavaScript e de acessibilidade.
6. **Testes com serviços reais de teste**: PostgREST, Auth, Storage, e os scripts `scripts/e2e*.ts` em um projeto de teste (nunca o de produção).
7. **Configurar a operação Ageu** conforme `HOMOLOGACAO.md`, seção 4. Manter agentes e travas desligados até a revisão.
8. **Canal a canal**: ligar cada integração com credencial, teste e autorização. Marcar o canal como `partial` ou `homologated` só com evidência.

## Pendências de implementação

Itens do prompt master sem cobertura completa no código:

- Adaptador de API de anúncios para alterar campanha publicada.
- Conexão de vídeo.
- Outras fontes de editais além do PNCP (atas, contratos e PCA já têm código).
- Coleta de fontes reais de sinais (nenhuma foi coletada).
- Verificação de alegações de peças criativas além de padrões de texto.
- Conferência de prefixos de CNAE dos parceiros contra o IBGE.
- Limpeza dos termos "kit" e "agenda" do PNCP.
- Calendário 2027: reconferir datas de feiras e a Portaria de SP.
- Cálculo de custo de imagem; registro de horas de operação.
- Carteira, métricas, relatórios e `/hoje` paginados (hoje carregam tabelas inteiras).
- Dupla contagem de pedido importado e entregue pelo Radar na carteira.
- Jobs de reativação (`src/modules/reactivation/jobs.ts` está vazio).
- Plano do diretor com anúncios, orçamento e riscos de mídia.
- Envio de e-mail (não existe provedor no sistema).
- Monitoramento: alertas e endpoint de saúde.
- Expurgo e anonimização de dados pessoais, e base legal documentada (LGPD).
- SLA com feriados e calendário configurável.
- Worker na VPS: conferir o `--env-file=.env.local` na imagem (`OPERACAO.md`, seção 2.1).

## Como retomar

1. `git status` e `git log` em `radar-2.0`. O que não está commitado é trabalho em andamento.
2. Antes de mudar qualquer coisa, reler `HOMOLOGACAO.md` (estados) e `OPERACAO.md` (ordem de publicação).
3. Depois de cada mudança: `npm test`, `npm run lint`, `npm run typecheck`, e `npm run build` com variáveis de ambiente.
4. Commits por frente, sem push para `main`.

## Modelos

Opus proibido pelo dono (25/12/2026), também dentro do produto. Teto: Claude Sonnet 5.6. Direção, frentes e auditoria em Sonnet; documentação em Haiku. Ver `AGENTES.md`, seção 1.
