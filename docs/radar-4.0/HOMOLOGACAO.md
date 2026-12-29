# Homologação — 4.0

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

**Nada homologado.** Nenhum roteiro foi executado, nenhum provedor chamado, nenhum ID remoto ou custo real existe. SHA avaliado por teste local: [EXECUCAO](EXECUCAO.md). Estados usados: NÃO TESTADO, BLOQUEADO EXTERNO (falta acesso). Quando rodar, registrar: ID, SHA, data/fuso, ambiente, versão da API, pré-condição, ação, esperado, observado, ID remoto sanitizado, custo, estado, responsável.

## H4
| ID | Roteiro | Estado | Precisa de |
|---|---|---|---|
| H4-01 | Auth, RLS, Storage reais | BLOQUEADO EXTERNO | Supabase de staging |
| H4-03 | Pesquisa Anthropic | BLOQUEADO EXTERNO | chave e teto |
| H4-04 | Amostra 30–50 | BLOQUEADO EXTERNO | amostra autorizada |
| H4-05 | PNCP/parcerias/concorrência | BLOQUEADO EXTERNO | autorização para ligar o agente em app publicado |
| H4-06 | Diretor/Skills/processos | BLOQUEADO EXTERNO | staging |
| H4-07 | E-mail Resend | BLOQUEADO EXTERNO | domínio e chave |
| H4-08 | WhatsApp Cloud | BLOQUEADO EXTERNO | app e número |
| H4-09 | Webchat/formulários | BLOQUEADO EXTERNO | staging |
| H4-10 | Propostas/kits/margem | BLOQUEADO EXTERNO | staging e catálogo real |
| H4-11 | Google Ads | BLOQUEADO EXTERNO | OAuth, developer token, conta |
| H4-12 | Meta Ads/Lead Forms | BLOQUEADO EXTERNO | app e conta |
| H4-13 | OpenAI/Runway | BLOQUEADO EXTERNO | chaves e teto |
| H4-14 | Marketing/social | BLOQUEADO EXTERNO | conta própria, revisão do app Meta, 0060 |
| H4-15 | Gmail/Drive/Calendar | BLOQUEADO EXTERNO | conta de teste, 0062 |
| H4-16 | Reunião/transcrição | BLOQUEADO EXTERNO | provedor de transcrição |
| H4-17 | Reputação | BLOQUEADO EXTERNO | perfil Google, acesso à API, 0060 |
| H4-18 | Materiais | BLOQUEADO EXTERNO | staging |
| H4-19 | Fiscal | BLOQUEADO EXTERNO | staging e 0063 aplicada nele |
| H4-20 | Funil e receita | BLOQUEADO EXTERNO | staging e conjunto conhecido |
| H4-21 | Carga e worker | BLOQUEADO EXTERNO | staging |
| H4-22 | UX final | BLOQUEADO EXTERNO | staging (o verificador local usa Supabase falso) |
| H4-23 | Ciclos A/B/C | BLOQUEADO EXTERNO | itens acima |
| H4-24 | Smoke de produção | BLOQUEADO EXTERNO | autorização de publicação |

## H38, H3, H3-X, H01–H28
Regra: faltando staging, conta, amostra ou autorização, o estado é BLOQUEADO EXTERNO; NÃO TESTADO fica só para o que poderia rodar hoje.

| Conjunto | Estado | Falta |
|---|---|---|
| H38-01, 02, 05, 06, 07, 08, 09, 12, 13, 14, 15, 17, 18 | BLOQUEADO EXTERNO | staging; canais reais como em H4 |
| H38-03, 04, 10, 11, 16 | BLOQUEADO EXTERNO | staging e contas de Ads, social, Google, transcrição |
| H3-01..18 e H3-X01..10 | BLOQUEADO EXTERNO | staging; o texto dos roteiros 3.0 não estava disponível na sessão |
| H01..H28 | BLOQUEADO EXTERNO | [REGULARIZACAO](REGULARIZACAO_2.2.md) |

## Ciclos integrais
| Ciclo | Estado | Primeiro bloqueio |
|---|---|---|
| A — prospecção e recompra | BLOQUEADO EXTERNO | pesquisa e canal de envio reais |
| B — marketing e inbound | BLOQUEADO EXTERNO | staging para landing e lead |
| C — reunião, documentos, pós-venda | BLOQUEADO EXTERNO | conta Google e transcrição |

## Regressões
Somente locais: ver [EXECUCAO](EXECUCAO.md).
