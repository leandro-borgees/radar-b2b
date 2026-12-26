# Homologação — Radar 2.1

> Atualização (26/12/2026): o 2.1 foi depois publicado em `main`/produção. O texto abaixo é o registro anterior à publicação. Estado atual em `../radar-2.2/`.

## Estado (26/12/2026)

**Nada homologado.** Nenhum provedor real foi exercitado com o código do 2.1. Branch `radar-2.1` não publicado.

Evidência local: `npm run typecheck`, `npm run lint`, `npm run build` passam; `npm test` com 723 aprovados, 1 pulado (leitura por papel de `assistant_messages`, `it.runIf` em `tests/rls-matrix.test.ts`) e 1 `todo` (roteiro de UI que exige app no ar com Supabase, `tests/e2e/roteiros.test.ts`). Simulação não conta como homologação.

Banco: migração `0021_research_runs.sql` aplicada em produção em 26/12/2026 a pedido do dono, **sem backup verificado**. Não há migração pendente. Falta conferir a tabela, as políticas e o drift.

## Antes de começar

- Supabase de teste separado e Preview com variáveis próprias. Nunca usar o banco real como teste descartável.
- Autorização do dono para cada efeito externo ou pago; contatos próprios ou de teste.
- Backup verificado e restauração testada em projeto isolado.

## Roteiros (seção 16). Todos pendentes

| # | Roteiro | Aprovado quando | Depende de |
|---|---|---|---|
| 1 | Pesquisa real | empresa nova, URL conferível, sinal para revisão; repetir não duplica; custo registrado | Anthropic |
| 2 | Ciclo dos agentes | descoberta até abordagem, com retentativa, cancelamento e pausa geral | agentes ligados, fontes permitidas |
| 3 | Quotas e revogação | teto de IA e de pesquisa bloqueiam; autorização revogada não produz efeito | idem |
| 4 | Enriquecimento | precisão e duplicatas medidas em 30–50 empresas | amostra autorizada |
| 5 | Score e SLA | lead de cada origem na fila, com feriado respeitado | dados reais |
| 6 | E-mail | envio, entrega, resposta, bounce, descadastro, parada da cadência | Resend (só com relação prévia) |
| 7 | WhatsApp | template, janela de 24h, opt-out, resposta automática | app Meta |
| 8 | Atendimento até cotação | conversa, catálogo, rascunho, handoff, proposta, arte/produção em teste | catálogo com preço e custo |
| 9 | Leads | site, Google e Meta chegam ao CRM com atribuição até a venda | contas de anúncio |
| 10 | Mudança de campanha | pausa/reativação/verba conferidas no provedor; erro incerto reconciliado | autorização de anúncio |
| 11 | Estúdio | texto, imagem, vídeo, aprovação, custo, exportação | OpenAI, Runway, bucket |
| 12 | Parceiros, PNCP, retenção | achado com evidência; edital/PCA/ata/contrato real; um envio só | Anthropic, WhatsApp |
| 13 | Métricas e relatório | venda e perda de teste aparecem sem contar rascunho ou simulação | dados de teste |
| 14 | Segurança | RLS por papel, Auth, Storage, links públicos, SSRF, injeção de prompt no ambiente publicado | Preview |
| 15 | Volume e saúde | centenas/milhares de leads e jobs; `/api/health` e alertas | Preview |
| 16 | UI | desktop e celular, teclado, formulários, estados vazios e de erro | Preview |

Registre cada execução: data, ambiente, commit, passos, resultado e evidência (sem dado pessoal nem segredo).
