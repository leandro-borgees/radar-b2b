# Conformidade — lacunas da 3.6 revisitadas

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

**As 156 exigências não foram recontadas.** O número 109 atendidas / 46 parciais / 1 ausente é histórico (3.6, [CONFORMIDADE 3.0](../radar-3.0/CONFORMIDADE.md)) e não vale como resultado desta branch. Aquele documento lista as 46+1 só em resumo por melhoria, sem correspondência item a item; aqui o denominador é **cada lacuna nomeada** nesse resumo. Não há percentual.

Estados: **ATENDIDA** (no código, só N1) · **PARCIAL** · **AUSENTE** · **BLOQUEADO EXTERNO**. Em "quando": 3.7 (publicada), O1 (commit `76c2d6b`), O2 (segundo commit sobre `76c2d6b`).

| # | Lacuna na 3.6 | Estado | Quando | Evidência / o que falta |
|---|---|---|---|---|
| 01a | Execução por fluxo grava só a forma | ATENDIDA | O2 | `skills/sanitize`: campos marcados "registrar", mascarados |
| 01b | Exemplos em JSON cru e fixos | ATENDIDA | O2 | `skills/examples-form`; volta ao JSON se não couber |
| 02 | Só oportunidade aciona Skill, sempre com aprovação | ATENDIDA | pós-O2 | `director/delegation`; inicia processo só em "com aprovação" ou "automático limitado"; os do catálogo vêm em "sugestão" |
| 03a | Frescor das métricas | ATENDIDA | 3.7 | `ads/freshness` |
| 03b | Janela de atribuição | ATENDIDA | 3.7 | `ads/analysis`, `funnel` |
| 03c | Campanhas de fora não sincronizam | ATENDIDA | O2 | `ads/external` (0062), só leitura |
| 03d | Quota / 429 | PARCIAL | — | `ads/http` repete leitura em 429/503; sem cota persistida por conta |
| 03e | Sugestão de público e pausa | ATENDIDA | 3.7 | `ads/audience`, `proposals`; público só Meta por idade |
| 03f | Desfazer verba | ATENDIDA | 3.7 | `ads/executor`, novo pedido com os mesmos limites |
| 04a | Diretor não alimenta o calendário (era a ausente) | ATENDIDA | 3.7 | `director`, sugestões editoriais (0058) |
| 04b | Marca não orienta a escrita | ATENDIDA | 3.7 | `marketing/brand` |
| 04c | Responsável do calendário | ATENDIDA | 3.7 | `marketing/editorial` |
| 04d | Publicação por API | PARCIAL | O1 | Facebook/Instagram (0060); LinkedIn, vídeo, carrossel manuais; N3 BLOQUEADO EXTERNO |
| 04e | Custo de imagem | PARCIAL | 3.x | `studio/image` só grava `cost_usd`/`cost` se vierem na resposta; senão fica nulo; sem provedor real |
| 05 | Fotos sem otimização | ATENDIDA | O2 | `catalog-image`, `next.config.ts`; sem medição |
| 06a | Resposta sem fonte e confiança | ATENDIDA | O1 | `attendance/review` |
| 06b | Data e destino corrigidos não vão à oportunidade | ATENDIDA | O1 | `attendance/corrections`; destino exige 0061 |
| 07a | Origem por item e campo | ATENDIDA | pós-O2 | `sales/origins` (0064); sem a migração aparece "não registrada" |
| 07b | Impostos só como texto | PARCIAL | — | `proposal-view` segue com texto da operação |
| 08a | Local de entrega | ATENDIDA | 3.7 | `kits` |
| 08b | Compatibilidade | ATENDIDA | 3.7 | `kits/rules` |
| 08c | Seleção com IA | ATENDIDA | O2 | `kits/ai-ranking` (só ordena) |
| 08d | Adequação e qualidade | ATENDIDA | 3.7 | `kits/configure`; sem nota não inventa |
| 08e | Comparação visual e kits na página | ATENDIDA | pós-O2 | `s/[slug]/kit-comparison`; não vista em navegador |
| 09a | IA só recebe memória pelas Skills | PARCIAL | — | decisão registrada, sem mudança |
| 09b | Retenção e marketing não usam memória | ATENDIDA | O2 | telas `/carteira` e campanhas |
| 10a | Rascunho no Gmail e escrita na Agenda | PARCIAL | O2 | `connectors/write` (0062); sem anexos nem escolha de thread |
| 10b | Importação de preço sem validar piso | ATENDIDA | pós-O2 | `kits/import-floor`; a edição manual de um produto continua sem conferir |
| 10c | Fatos ligados a documentos | PARCIAL | — | fato aceita fonte "documento" com link; sem vínculo automático a trecho |
| 11a | Transcrição depende de provedor | BLOQUEADO EXTERNO | — | sem provedor homologado |
| 11b | Trocar empresa/oportunidade na revisão | ATENDIDA | O1 | `relinkMeeting` |
| 12a | Versão nos eventos | ATENDIDA | O1 | `FUNNEL_EVENT_VERSION = 2` |
| 12b | "Negociação" reconhecida pelo nome | ATENDIDA | O1 | chave estável (0061); sem ela, pelo nome |
| 12c | Experimentos sem aprovação e reversão | ATENDIDA | O1 | `learning/experiments` (0061) |
| 13a | Custo sem fornecedor, faixa e versão | ATENDIDA | 3.7 | 0059 |
| 13b | Agentes não sugerem exceção | ATENDIDA | O2 | `sales/exception-suggestion`, a pedido; não aprova |
| 13c | Sem margem realizada | ATENDIDA | 3.7 | `production/finance` |
| 14 | Passos sem responsável | ATENDIDA | O1 | 0061 |
| 15a | Imagem e vídeo sem revisão | ATENDIDA | O2 | revisão **humana** presa ao arquivo (0063); sem modelo visual |
| 15b | Pós-execução só em anúncios | PARCIAL | O2 | `quality/post-execution` lê só o que está no banco |
| 15c | Achados não atribuídos a agente | ATENDIDA | O2 | nulo quando não se sabe |
| 16 | Sem integração oficial de avaliações | ATENDIDA | O1 | `reputation/google-reviews` (0060); N3 BLOQUEADO EXTERNO |
| 17a | PDF só texto | ATENDIDA | 3.x/O2 | `materials/assets` |
| 17b | Visitas contam robôs | ATENDIDA | O1 | robôs óbvios separados (0061) |
| 18a | Volume e custo vazios no catálogo | ATENDIDA | O2 | texto de onde sai a medida, sem número inventado |
| 18b | Sem retorno consolidado | ATENDIDA | O2 | `processes/returns` |

O total de linhas coincidir com 46 é acaso: não são as 46 parciais item a item.

**Contagem das lacunas nomeadas:** 46 linhas: 37 ATENDIDA, 8 PARCIAL, 1 BLOQUEADO EXTERNO.

O que entrou depois de O2 foi conferido só com os testes afetados, antes das três correções da revisão. A suíte completa e o verificador de telas não foram rodados (dono dispensou).

## Lacunas novas ou restantes (spec 3.8, fora da lista acima)
Gestão de campanha externa vinculada; avaliação apagada no Google; medição de imagem; itens de Q22 em [REGULARIZACAO](REGULARIZACAO_2.2.md); estados de conexão da seção 10 só em parte: as telas mostram configurado/não configurado, conectada/com erro e, na equipe, revogado; não há TESTE OK, HOMOLOGADO, DEGRADADO, BLOQUEADO, REVOGADO por conexão, LIVE AUTORIZADO nem a última verificação nesse formato.

## Fora do código
N2–N5 sem evidência; ciclos A/B/C e roteiros não executados; 0026–0059 entraram em produção sem staging.
