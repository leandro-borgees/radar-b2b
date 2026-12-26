# Radar 2.1 — execução

> Atualização (26/12/2026): o 2.1 foi depois publicado em `main`/produção. O texto abaixo é o registro anterior à publicação. Estado atual em `../radar-2.2/`.

Base: `main` em 739b4cb (26/12/2026). Branch: `radar-2.1` (local, não publicado).

## Contratos entre frentes
- Sem Opus; teto Sonnet 5.6; sem fallback silencioso.
- Um runtime só (`src/modules/agents`). Nomes de agentes e ferramentas existentes não mudam.
- Migrações só aditivas e só quando o dono pedir.
- Cada frente edita só seus arquivos; commits por caminho; sem push.

## Migrações
`0021_research_runs.sql` aplicada em produção em 26/12/2026 a pedido do dono, sem backup verificado. Nenhuma pendente.

## Frentes e estado
| Onda | Frente | Estado (código e teste local; nada homologado) |
|---|---|---|
| 1A | Pesquisa web (5) | d1fd441, c53e4f1; sem consulta real |
| 1B | Orquestração (6) | f0141d8, c53e4f1 (semana, canais, frentes paralelas) |
| 2 | Enriquecimento, cadências, e-mail (7, 8) | db0fa3a; sem envio real |
| 3 | Atendimento, cotação (9) | 7fb771d, 55a0656; sem webchat nem envio de proposta |
| 4 | Ads e estúdio (10, 11) | db54108, c5f7988, ddd6b98 |
| 5 | Parcerias, PNCP, retenção, aprendizado (12, 13) | 0fbed7c; da 13 só tempo de operação |
| 6 | Saúde, LGPD (4, 14) | 55a0656; faltam backup, Preview, volume e UI |
| 7 | Ativação e entregáveis (15–17) | documentos escritos; homologação pendente |

Verificação: typecheck, lint, build e 723 testes (1 pulado, 1 `todo`).

Documentos: `MATRIZ_FUNCIONAL.md`, `HOMOLOGACAO.md`, `ATIVACAO_AGEU.md`, `INTEGRACOES.md`, `SEGURANCA.md`, `CONTINUACAO.md`.
