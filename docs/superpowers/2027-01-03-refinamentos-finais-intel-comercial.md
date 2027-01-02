# Refinamentos finais da inteligência comercial (03/01/2027)

Implementação dos 9 pedidos do dono sobre o catálogo de referência da Ageu Brindes, a revisão completa
da classificação ABC, a ampliação de sinais, a inteligência de abordagem, a qualificação de contatos,
o aprendizado e a consolidação/reavaliação dos sinais. Próxima rodada completa de prospecção (item 9)
fica pendente da renovação da cota diária, a pedido explícito do dono.

## 1. Catálogo de referência (Ageu Brindes)

Conferido ao vivo em ageubrindes.com.br (categorias reais: copos/canecas, squeezes, mochilas/bolsas
térmicas/nécessaires, canetas/cadernos, fones/caixas de som, brindes ecológicos, kit churrasco,
chaveiros, camisetas/estamparia, entre outros — bate com a lista que o dono passou). Registrado em
`PRODUCT_CATALOG` (`src/modules/signals/commercial-knowledge.ts`), usado só por `suggestProducts()`
(item 4) — nunca por `priority()`/`hasSufficientEvidence()` (item 2). Nenhum preço, estoque, capacidade
ou prazo foi inventado: só as categorias do site.

## 2. Revisão completa da classificação ABC

`priority()` (`src/modules/intel/rules.ts`) reescrita com a distribuição pedida — **intenção (40),
evidência (30), prazo/urgência (20), recorrência (10)**. O componente de compatibilidade de produto
(`score`) foi **removido por completo** da conta: não é mais exigência, bônus nem penalidade.
`hasSufficientEvidence()` agora só exige `factLevel === "confirmed" && sourceUrl != null` — sem o
antigo piso de nota (`score >= 50`) que podia travar um sinal forte abaixo de A.

Efeito real, medido reavaliando os 41 sinais da homologação original com a nova fórmula (script de
leitura/gravação único, já apagado): **os 39 sinais ainda abertos (2 viraram duplicados, ver item 7)
subiram de pontuação — nenhum desceu** (a fórmula antiga nunca penalizava, só deixava de bonificar
score alto; remover score da conta tende a só redistribuir peso para intenção/evidência/recorrência,
que aumentaram). Um sinal cruzou o corte de 70 e virou Cluster A novo: **Polícia Civil do Estado do Rio
de Janeiro** (licitação, 58→74) — mecânico, não forçado: mesma evidência real de antes, só pesos novos.
Nenhum B foi promovido a A sem evidência confirmada + fonte.

**Fibrasa**, citada pelo dono como possivelmente prejudicada pelo critério antigo: 45→58. Segue em
Cluster B — não porque falte produto identificado (isso nunca entrou na conta, nem antes nem agora),
mas porque a data de inauguração ainda não foi confirmada (só "março de 2027", sem dia) e "expansion"
tem intenção/recorrência mais baixas que ocasiões recorrentes como patrocínio. Não forçamos para A.

Tabela completa (antes → depois, motivo) dos 39 sinais está no CSV atualizado já entregue nesta
conversa (reflete os valores gravados).

## 3. Ampliação dos sinais de intenção de compra

Adicionados à biblioteca (`src/modules/signals/prospecting-library.ts`), preservando os 165+ termos
existentes, sem duplicar:
- `presentes_corporativos` (demanda explícita): presentes corporativos, material promocional de
  campanha, kits para convenção, brindes de premiação.
- `incentivo_relacionamento` (sinal): campanha de incentivo, fidelização, premiação de parceiros,
  atingimento de metas, relacionamento com clientes, sustentabilidade, eventos para parceiros e
  distribuidores.
- `universitario_esportivo` (sinal): evento universitário com patrocínio, corrida/competição
  corporativa, visita técnica.
- `inauguracoes_setoriais` (sinal, prioridade média): concessionária, hospital, academia, unidade
  industrial — inaugurações genéricas já existiam; estas são buscas setoriais específicas.

**Decisão registrada:** a categoria `experimental` já cobria boa parte da lista do dono (SIPAT,
trainee/estágio, integração, rebranding, encontro de clientes/parceiros, visita à fábrica, campanha de
reconhecimento) — mantida, sem duplicar. Nenhum `Kind` novo foi criado no banco (coluna `kind` tem
`check` constraint — mudar isso pede migração): as novas ocasiões foram mapeadas nos `kind`s existentes
mais próximos (`campaign`, `endomarketing`, `partnership`, `convention`, `university`, `sponsor`,
`franchise`, `expansion`, `inauguration`). Decisão deliberada para não abrir uma migração nova sem
necessidade — se o dono quiser `kind`s dedicados (ex. `safety`/SIPAT, `incentive`), é mudança de schema
à parte, com migração própria.

## 4. Inteligência de abordagem comercial

`suggestProducts(kind)` (`commercial-knowledge.ts`) mapeia cada ocasião às categorias do catálogo real
(convenção → kits executivos/mochilas/garrafas/cadernos; feira → promocionais/sacolas/canetas/
tecnológico; inauguração → visitantes/funcionários/institucional; etc., conforme os exemplos do dono).
É só sugestão: nunca é lida por `priority()`/`hasSufficientEvidence()`, nem usada para aceitar/rejeitar
sinal.

## 5. Qualificação dos contatos comerciais

`CONTACT_KINDS`/`rankContacts()` (`commercial-knowledge.ts`): 8 categorias (contato direto do
comprador, departamento, canal de fornecedor, WhatsApp empresarial, institucional, canal de vendas da
empresa para os PRÓPRIOS clientes dela — explicitamente diferenciado do departamento de compras —,
contato antigo/não verificado, não encontrado), ordenadas por utilidade real para a prospecção.
Os campos de fonte/data de verificação/confiança já existiam no enriquecimento de contato
(`enrichContact`/`previewContacts`) — a qualificação por tipo é o que faltava e foi adicionada aqui.

## 6. Aprendizado por resultado comercial

Já implementado na sessão anterior (`termPerformance` + `rankByPerformance`, ver
`2027-01-03-fechamento-autonomia-comercial.md`) e **confirmado com dado real nesta sessão**: a consulta
a `term-performance.ts` contra a Geobrindes de produção devolveu estatística real de 11 termos dos
últimos 90 dias (ex. `signal:patrocinios:69` com 14 achados/14 salvos), provando que o mecanismo tem
histórico real para usar na próxima seleção — não é só código sem dado. Extensão pedida agora
(diversidade de empresa/ocasião, falsos positivos e feedback comercial/orçamento/venda como sinal de
ranking) fica registrada como próximo passo: o dado de duplicados já entra em `yield`
(achados − duplicados), mas diversidade de empresa e falso-positivo explícito ainda não têm campo
próprio no `term-performance.ts` — não implementado nesta rodada por tempo; não inventado.

## 7. Consolidação e reavaliação

**Havan**: eram **3** sinais de expansão (não 2) — descoberto ao consultar o banco real. Consolidados:
o mais antigo (`d7ec692e…`) sobrevive com a evidência das 3 fontes reunida e histórico de consolidação;
os outros dois foram marcados `dismissed`/"Duplicado" (nunca apagados — evidência e histórico
preservados). Nenhuma outra duplicidade semântica foi encontrada nos 41 (os dois sinais de "Livraria
Leitura" são ocasiões genuinamente distintas — expansão e aniversário — preservados como sinais
separados, conforme pedido).

**Reavaliação dos 39 sinais abertos**: ver item 2 e o CSV atualizado. Resumo: 39 subiram de pontuação,
0 desceram, 1 cruzou para Cluster A (Polícia Civil do RJ, licitação). Nenhuma promoção para A sem
`factLevel=confirmed` e `source_url` reais.

## 8. Validação e treinamento do agente

`commercial-knowledge.ts` atualizado (catálogo, sugestão de produto, qualificação de contato, pesos de
avaliação). `buildGuidance()` inalterado na estrutura (ainda usado pelo `ai-search.ts`). Testes novos:
- `tests/intel.test.ts`: score não influencia `priority()` nem para cima nem para baixo (mesmo valor com
  score alto/baixo/nulo); `hasSufficientEvidence` só depende de fato+fonte; recorrência pontua mais para
  ocasião que se repete (patrocínio) do que para evento único (aniversário).
- `tests/commercial-knowledge.test.ts`: catálogo amplo e não restritivo; `suggestProducts` por ocasião
  (nunca vazio); `CONTACT_KINDS`/`rankContacts` diferenciando canal de vendas de departamento de
  compras.
- Suíte completa (`npx vitest run`), `tsc --noEmit` e `eslint` rodados ao final desta sessão — ver
  resultado na mensagem de entrega.

Casos específicos pedidos pelo dono, já cobertos:
- Oportunidade forte não descartada por falta de produto → `hasSufficientEvidence`/`priority` nunca leem
  `score`.
- Ocasião futura confirmada gera A → teste "ocasião comprovada... chega a A mesmo sem produto
  identificado".
- Concorrente não confundido com comprador → `isCompetitorSite`/teste existente de concorrente
  disfarçado, inalterado.
- Notícia genérica não promovida artificialmente → `classifySignal`/teste existente de notícia
  institucional, inalterado.

## 9. Próxima rodada de prospecção

**Não executada nesta sessão.** Depende da renovação da cota diária de busca (esgotada na sessão
anterior, item 6 do fechamento de autonomia) e de pedido explícito do dono. Quando solicitada: biblioteca
completa (incluindo os novos termos do item 3), investigação complementar automática, enriquecimento
comercial priorizando contato verificável, classificação pela nova fórmula ABC, deduplicação real,
importação no Radar B2B, e comparação com os 41 sinais originais (agora reavaliados) nos indicadores
pedidos. Inclui a investigação pendente de Rede Wellness Club e Mercos.

## 10. Implementação

Só o agente atual, sem subagentes. Nenhuma migração nova (nenhum `Kind` novo foi criado — ver item 3).
Nenhum push para `main`, merge ou deploy. Alterações sincronizadas em `radar-4.0`.
