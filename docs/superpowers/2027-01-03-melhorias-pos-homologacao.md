# Melhorias pós-homologação — 03/01/2027

A partir da análise independente do CSV dos 41 sinais, o dono pediu 8 melhorias. Todas foram
implementadas e testadas (TDD); o item 8 (reavaliação) rodou como consulta somente leitura contra a
Geobrindes real, sem escrever nada no banco.

## 1. Ocasião comprovada ≠ intenção de compra declarada

`factLevel` passou a ser sobre o FATO/ocasião (aconteceu/vai acontecer, com fonte), não sobre a
empresa ter dito que vai comprar brindes — isso é papel do novo campo `score` (compatibilidade com os
produtos). A IA agora devolve os dois campos explicitamente (`src/modules/signals/ai-draft.ts`), e
`hasSufficientEvidence` (`src/modules/intel/rules.ts`) deixa virar Cluster A com ocasião confirmada +
boa compatibilidade de produto, mesmo sem intenção de compra — mas trava quando a compatibilidade é
fraca (score < 50). Nada force A artificialmente: é preciso ocasião real + fonte + compatibilidade.

## 2. Investigação complementar sob demanda

Botão "Investigar mais" em `/sinais` (ação `investigate`, `src/modules/signals/enrichment.ts:confirmOccasion`):
uma busca extra cobrindo os 6 pontos pedidos (participação, data, identidade, papel comercial,
necessidade, canal), priorizando fonte oficial da empresa e do organizador. Só registra o texto no
histórico do sinal — nunca muda status ou cluster sozinha; o dono decide depois de ler.

## 3. Datas aproximadas (mês/trimestre), sem inventar dia

Novo `approxOccasionDate` (`src/modules/radar/text.ts`), aplicado em `toCandidate` quando a IA não
extrai dia exato: reconhece "março de 2027", "1º trimestre de 2027" etc., usa o primeiro dia do
período só para ordenação e deixa explícito no texto ("data aproximada: ..., dia não divulgado") —
nunca apresenta como data exata. Conferido contra os dados reais: recupera Fibrasa ("março de 2027"),
Rede Wellness Club ("janeiro de 2027"), Ademicon, Vivara e Mercado Livre, que hoje ficam com
`data_ocorrencia` vazia apesar de a evidência já citar o mês.

Sobre a Prime As Built 3D (2026 vs. 2027): a instrução da IA agora proíbe presumir o ano de uma
edição futura de evento recorrente quando a fonte não disser — nesse caso `occursOn` fica null em vez
de assumir o próximo ano.

## 4. Deduplicação por oportunidade (Havan e casos futuros)

Nova `findSimilar` (`src/modules/intel/rules.ts`), a mesma checagem de `ambiguity()` mas devolvendo o
registro batido. `storeSignals` agora, ao detectar um sinal parecido de fonte diferente, acrescenta o
link da outra matéria na evidência do NOVO sinal (sem tocar no antigo, sem apagar nada) — o sinal
continua indo para revisão como antes, mas já mostra as duas fontes da mesma oportunidade. Conferido
contra o caso real: os dois sinais da Havan (Gazeta do Povo e Agência GBC) são de fato o mesmo plano
de expansão, então esse caso teria ficado com os dois links juntos se já estivesse em produção.

## 5. LinkedIn: nunca substituir o domínio em silêncio

`buildGuidance` (`src/modules/signals/commercial-knowledge.ts`) agora instrui explicitamente: consulta
com `site:<domínio>` deve pesquisar só ali, e sem resultado real desse domínio, devolver vazio — nunca
trocar por outro site sem avisar. No relatório da execução (`runProspecting`/`scripts/prospect.ts`),
cada termo que mirava `site:linkedin.com` agora mostra separadamente quantos resultados vieram de lá
(`linkedinFound`) contra o total (`found`), e o total de consultas que miraram o domínio e não trouxeram
nada dele (`linkedinZeroResults`) aparece destacado.

## 6. Demanda explícita: nem todo achado da consulta é um pedido real

Nova regra em `FALSE_POSITIVE_RULES`: consulta de demanda explícita não significa que todo resultado
seja, de fato, um pedido de orçamento — só conta quando a evidência é a própria empresa pedindo
fornecedor/orçamento; notícia genérica que só cita "brindes" é descarte, mesmo vinda dessa consulta.

## 7. Aprendizado contínuo: taxa de sucesso por termo

Novo módulo `src/modules/signals/term-performance.ts`: agrega, por termo da biblioteca, consultas,
achados, salvos, duplicados e custo (via `research_runs`, religando pelo texto já resolvido na data de
cada execução). `scripts/prospect.ts` agora imprime, ao final, os termos de melhor rendimento e os que
não renderam nada salvo em 2+ consultas — material para o dono decidir quais reduzir. (Ainda não ajusta
sozinho o peso dos termos na biblioteca: isso fica para quando houver histórico suficiente.)

## 8. Reavaliação dos 41 sinais reais (consulta, sem escrever no banco)

Rodada contra a Geobrindes de produção, somente leitura:

- **Cluster**: A 0 · B 28 · C 11 · licitação 2 — sem mudança, porque nenhum dos 39 sinais privados tem
  `fact_level`/`score` preenchidos no banco (foram coletados antes desta correção); a régua nova só
  vale para extrações novas a partir de agora.
- **Datas recuperáveis**: Ademicon, Vivara, Fibrasa, Rede Wellness Club e Mercado Livre — confirmado
  acima.
- **Duplicata confirmada**: Havan (2 sinais, mesmo plano de expansão, fontes diferentes).
- **Prioridade para investigação complementar** (maior potencial comercial privado, todos priority 64):
  Atlantica Hospitality International, Accor, Onfly, VOLL e Paytrack — os 5 patrocinadores da LACTE
  2027. São o primeiro lote recomendado para o botão "Investigar mais" antes de qualquer decisão de
  aceitar como oportunidade.

## Testes

Suíte completa, lint e typecheck rodados depois de toda a implementação (ver commits). Nenhuma
migração foi aplicada; nenhum dado real foi alterado nesta rodada — a reavaliação do item 8 foi
consulta pura.
