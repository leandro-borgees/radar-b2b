# Matriz funcional — 4.0

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

Estados de código: **SEM LACUNA NOMEADA** = as lacunas conhecidas foram fechadas (não houve auditoria subrequisito a subrequisito do prompt); **PARCIAL** = falta algo citado. N1 = teste local (PGlite, provedores imitados); resultado final em [EXECUCAO](EXECUCAO.md). N2/N3/N4 e ativação estão detalhados em [HOMOLOGACAO](HOMOLOGACAO.md) e [ATIVACAO](ATIVACAO.md). Responsável: C código, D dono, P provedor.

**Ainda não feito:** a matriz dos subrequisitos originais do prompt 3.0 (arquivo não disponível na sessão) e a recontagem dos 69 requisitos da 2.2 (ver [REGULARIZACAO](REGULARIZACAO_2.2.md)).

## 18 melhorias
Para todas: **N2 BLOQUEADO EXTERNO** (sem staging), **N3 BLOQUEADO EXTERNO** quando há provedor, **N4 BLOQUEADO EXTERNO** (sem autorização de publicação), **ativação não feita** (o que é novo nesta branch não está em produção).

| ID | Código | Onde (em `src/modules/`) | Teste local (`tests/`) | Migração | Falta (resp.) | Risco |
|---|---|---|---|---|---|---|
| R38-01 Skills | SEM LACUNA NOMEADA | `skills/sanitize`, `skills/examples-form`, `skills/active` | `skill-runs-sanitize`, `skills` | — | exercitar catálogo em staging (D) | dado privado em campo marcado "registrar" |
| R38-02 Diretor | PARCIAL | `director/delegation`, `director/decisions` | `director-delegation` | — | não inicia processo sozinho (C) | delegação automática limitada a 5/dia |
| R38-03 Tráfego | PARCIAL | `ads/external` | `ads-external-sync` | 0062 | vincular campanha externa para gerir; cota por conta (C) | espelho é só leitura; até 1000 campanhas |
| R38-04 Social | PARCIAL | `marketing/social-adapter`, `meta-social`, `deliveries` | `social-api` | 0060 | LinkedIn, vídeo e carrossel manuais; custo de imagem fica nulo se o provedor não informar (C/P) | publicação pública; flag OFF |
| R38-05 Páginas | PARCIAL | `src/app/s/[slug]/catalog-image.tsx` | `catalog-images`, `landing` | — | medir antes/depois (D); comparação de kits não está na página pública (C) | — |
| R38-06 Atendimento | SEM LACUNA NOMEADA | `attendance/review`, `corrections` | `r38-stages-ops`, `attendance*` | 0061 (destino) | homologar canais (D/P) | confiança é por regras, só para a equipe |
| R38-07 Propostas | PARCIAL | `sales/pdf-image`, `proposal-view` | `pdf-image-convert` | — | origem por item/campo (só o custo por fornecedor); impostos só como texto (C); anexos (ver R38-10) | total sem cálculo de tributo |
| R38-08 Kits | PARCIAL | `kits/ai-ranking`, `kits/configure` | `kits-ai-ranking`, `kits-config` | — | comparação na página pública (C) | IA só ordena; gasta cota |
| R38-09 Memória | PARCIAL | `companies/memory-context` | `memory-context` | — | agentes automáticos só recebem memória via Skills (decisão registrada) (C/D) | — |
| R38-10 Google | PARCIAL | `connectors/write`, `google` | `google-writes` | 0062 | anexos e escolha de thread no rascunho; importação de preço não valida piso; fato não se liga a trecho de documento (C) | `gmail.compose` também permite enviar |
| R38-11 Reuniões | PARCIAL | `meetings/service` | `meetings`, `r38-stages-ops` | — | transcrição real (P) | — |
| R38-12 Funil | SEM LACUNA NOMEADA | `crm/stages`, `reports/events`, `learning/experiments` | `r38-stages-ops`, `goal` | 0061 | reconciliar KPI em staging (D) | rascunhos de experimento passam a exigir aprovação |
| R38-13 Margem | PARCIAL | `sales/margin-policy`, `exception-suggestion` | `margin-policy` | 0063 | regra por produto não aparece no briefing nem na estimativa de kit (C) | regra mais estrita barra aceite |
| R38-14 Sazonal | SEM LACUNA NOMEADA | `seasonal/service`, `rules` | `r38-stages-ops`, `seasonal` | 0061 | homologar replanejamento (D) | — |
| R38-15 Fiscal | PARCIAL | `quality/media`, `post-execution` | `quality-media-post` | 0063 | sem modelo visual (revisão humana); pós-execução não consulta provedor nem registra custo (C) | peças aprovadas ficam bloqueadas até revisão |
| R38-16 Reputação | PARCIAL | `reputation/google-reviews` | `social-api` | 0060 | avaliação apagada no Google não é detectada (C); API do Google (P) | resposta pública; flag OFF |
| R38-17 Materiais | SEM LACUNA NOMEADA | `materials/assets`, `capture` | `materials` | 0061 (robôs) | gerar os cinco modelos com dados reais (D) | só robôs óbvios são separados |
| R38-18 Processos | SEM LACUNA NOMEADA | `processes/returns`, `catalog`, `worker/pool` | `process-returns`, `worker-pool` | 0062 (tipo de referência) | medir concorrência em infra real (D) | economia é estimativa, não receita |

Sem os roteiros de [HOMOLOGACAO](HOMOLOGACAO.md), nenhuma linha acima é "funcional em produção". Q22-01..12: [REGULARIZACAO_2.2](REGULARIZACAO_2.2.md).
