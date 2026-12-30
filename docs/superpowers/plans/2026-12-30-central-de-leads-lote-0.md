# Central de leads do dono + correção estrutural — LOTE 0 (plano)

> Só plano. Nenhum código nesta entrega. Para avançar ao LOTE 1, preciso da aprovação explícita do Leandro neste documento.

## 1. O que já existe e será reaproveitado (sem sistema paralelo)

| Precisa de | Já existe | Arquivo |
|---|---|---|
| Empresas, cidade/UF, porte | `companies` (`city`, `state`, `size_band`, `zone`) | `src/modules/companies/profile.ts` |
| Contato utilizável | cálculo `isUsable`/`effectiveStatus` sobre `contacts` | `src/modules/contacts/classify.ts` |
| Origem da oportunidade | `opportunities.first_origin` / `attributed_origin`, FK real `event_id` | `src/modules/crm/types.ts`, `src/modules/radar/ingest.ts:111-126` |
| Etapa / estado no funil | `stage_id` → `funnel_stages`, chaves estáveis (`stageByKey`) | `src/modules/crm/stages.ts` |
| Score 0–100 com motivos | `computeScore` já calcula `intent/icp/timing/value/contact/region` e grava `score_detail.lines` com o motivo de cada ponto | `src/modules/scoring/score.ts` |
| Feiras analisadas | tabela `events`, com `approach_text` (texto de abordagem do evento) | `src/app/(app)/radar/*`, `src/modules/radar/ingest.ts` |
| Sinais | tabela `signals`, 23 tipos (`KINDS`), `fact_level` (fato/hipótese) | `src/modules/signals/signal.ts` |
| Argumento + opções + mensagem por ramo | **já existe para empresas captadas automaticamente**: `PITCHES` por segmento (5 ramos cadastrados hoje: Eventos e brindes corporativos, Indústrias, Tecnologia, Construtoras, Redes de franquias), com argumento, 3 opções de produto e função de mensagem | `src/modules/prospecting/pitch.ts` |
| Mensagem variando por contexto (feira, inbound, recompra, proposta, segmento imobiliário/agência/RH) | `contextualApproach` já decide o tipo de abordagem certo e substitui `{empresa}`/`{feira}`/`{minha_empresa}` | `src/modules/crm/approach.ts` |
| Sugestão de produto por tipo de sinal (feira → caneta/sacola etc., não por ramo do cliente) | `THEMES` no dossiê da empresa | `src/modules/companies/dossier.ts:23-47` |
| Fila de contato | `buildQueue` (ordena por retorno vencido → inbound sem resposta → prioridade manual → score → contato → feira) | `src/modules/crm/queue.ts` |
| Central comercial de hoje | seções (inbound, atrasos, retornos, propostas, reativação, prospecção, sinais) + alertas | `src/app/(app)/hoje/*` |

**Conclusão importante:** a peça "argumento + mensagem por ramo" que o prompt pede **já existe**, só que isolada em `/empresas/prospectar` (captação automática) e com apenas 5 ramos cadastrados. O trabalho real do LOTE 2 é: (a) estender essa tabela de ramos/argumentos à taxonomia que cobre a carteira toda, não só os captados automaticamente; (b) ligá-la também a leads vindos de evento/sinal, que hoje não têm `segment`/`prospect_segment` preenchido; (c) somar o produto/kit sugerido do catálogo.

## 2. O que não existe e exige campo ou cálculo novo

| Falta | Onde precisa entrar | Tamanho |
|---|---|---|
| **Ramo humanizado** (nada traduz `cnae` ou `segment` cru em texto para o dono) | nova função pura de mapeamento, sem migração — usa `segment` quando existe, cai para `prospect_segment`, senão mostra "ramo não informado" | pequeno |
| **Descrição do que a empresa faz** (não existe campo de texto livre) | `companies` não tem esse campo. Duas opções, decisão do Leandro no LOTE 1: (a) deixar vazio com "descrição não informada" até existir enriquecimento; (b) nova coluna `companies.activity_description` (migração aditiva) preenchida manualmente ou por IA de pesquisa já usada no enriquecimento | média, decisão do dono |
| **Contador "não abordado" explícito** | não existe flag; hoje é inferido por ausência de atividade/`first_response_at`. Vou propor a definição na seção 4 — é cálculo, não campo novo |
| **Selo de estado único (novo/abordado/respondeu/descartado)** | não existe hoje um campo único; `stage_id` + `first_response_at` + `activities` dão os mesmos fatos espalhados. Proposta: cálculo derivado (sem migração) no LOTE 1; se o Leandro quiser um campo gravado em vez de derivado, migração aditiva simples no LOTE 2 |
| **Score rodando de verdade** | o motor existe, mas **hoje nenhuma das 253 oportunidades abertas em produção tem `score` calculado** (confirmei com uma consulta somente leitura: 0 de 253 com score). A tela de Leads novos vai precisar calcular na hora (via `computeScore`) para as que estiverem sem score, e isso deve rodar pra carteira toda, não só pra tela nova — isso é um ponto de atenção para o LOTE 2 |
| **Heróis do avô marcados no catálogo** (garrafa, copo térmico, caneta de metal, sacola, bolsa térmica) | não existe `is_featured`/`hero` em `products`. Migração aditiva simples: `products.is_hero boolean default false`, marcada manualmente nos 5 produtos — fora do escopo desta rodada (é pauta do LOTE 5, correção estrutural, já estava no prompt anterior) |
| **"Fonte/feira" com contagem de leads trazidos** | hoje a feira mostra participações, mas não um resumo "leads achados/novos/não abordados/última coleta" pronto. É consulta nova (sem migração) agregando `participations`/`opportunities` por `event_id` |

Nenhum item acima precisa de dado inventado: tudo deriva do que já existe ou de um campo adicional claramente rotulado como "não informado" até ser preenchido.

## 3. Definições únicas (para acabar com os números que não se reconciliam)

Conferi ao vivo no banco (consulta só leitura, sem alterar nada) para calibrar as definições — os números do prompt original (253/273/329/98/60) foram tirados num instante passado e já mudaram hoje (ex.: hoje há 0 oportunidades com score calculado, e a fila sem filtro de retorno futuro já bate nas 253 abertas, não mais 98). Isso prova exatamente o problema do prompt: cada tela usa um recorte diferente e os números andam sozinhos. Proponho fixar as definições abaixo como a fonte única, e cada contador da tela nova cita sua fórmula:

- **Lead novo**: oportunidade com `created_at` dentro da janela (7 ou 30 dias, aba na própria tela). Hoje: 253 oportunidades novas em 30 dias = 329 empresas novas em 30 dias? Não — são números diferentes porque uma empresa pode entrar sem virar oportunidade ainda (ex.: capturada, mas sem evidência de interesse) ou várias oportunidades por empresa raramente. A tela separa claramente "empresas novas" (achadas) de "leads novos" (oportunidade aberta).
- **Não abordado**: oportunidade aberta sem `first_response_at` e sem nenhuma `activities.kind` de contato manual registrada. Isso cobre tanto quem nunca recebeu mensagem quanto quem só foi "achado".
- **Contato utilizável**: existe ao menos um contato da empresa (ou da própria oportunidade) com telefone ou e-mail e `whatsapp_permission <> 'opted_out'` — já é exatamente `reachable()` de `queue.ts`, reaproveitado sem reescrever.
- **Aguardando resposta**: `inbound_at` preenchido e `first_response_at` nulo (o cliente procurou e ainda não foi respondido) — já é `awaitingReply()` de `queue.ts`.
- **Respondido**: `first_response_at` preenchido.
- **Estado único exibido no selo**: `descartado` (etapa `kind='lost'`) > `respondeu` (`first_response_at` preenchido) > `abordado` (existe atividade de contato ou `next_action_at` já passou de novo) > `novo` (nenhum dos anteriores). Um vocabulário só, sem duplicar com a etapa do funil (a etapa continua existindo por baixo, mas o selo da tela nova é este).

Com essas definições, os contadores da tela nova citam a fórmula entre parênteses (ex.: "42 não abordados — sem resposta e sem contato registrado") em vez de um número pelado.

## 4. Proposta de score (fatores, pesos, penalidades — aguardando aprovação)

O motor (`computeScore`) já existe com 6 critérios. Hoje os pesos são: intent 30, icp 20, timing 15, value 15, contact 15, region 5. Proposta para a tela "Leads novos" — **mesma fórmula, só com dois ajustes que preciso que o Leandro aprove antes de eu mexer**:

1. Hoje "contact" já penaliza falta de contato; proponho deixar como está (peso 15).
2. Hoje não existe um fator "ramo aderente ao que a Geobrindes vende" isolado — ele está embutido em `icp`. Proponho manter embutido (não criar 7º critério) e só documentar melhor o motivo exibido, para não mexer em pesos aprovados antes sem necessidade.

**Nenhuma mudança de peso proposta nesta rodada** — uso os pesos já aprovados e em produção. Se o Leandro quiser mudar algum peso, me diga qual e eu ajusto antes do LOTE 2.

**3 exemplos reais** (dados reais da carteira, sem score calculado hoje — calculei à mão com a fórmula atual para mostrar como ficaria):

1. **ZOUIL** — origem: Show Safra Mato Grosso 2027 (feira, `first_origin.channel = "event"`), sem ramo informado, sem contato utilizável. Score estimado: baixo (~15–25), classe C. Motivos: "feira confirmada" (+intent parcial), penalidade forte por "sem contato utilizável" e "sem ramo/ICP para avaliar aderência".
2. **ZANONI EQUIPAMENTOS AGRÍCOLAS** — mesma feira, mesmo estado dos dados. Score estimado também baixo (~15–25), classe C, mesmos motivos. Ilustra por que "feira" sozinha não basta pra pontuar alto sem contato.
3. **WEST MAQ** — mesma feira, mesma situação. Os três exemplos reais de hoje mostram o mesmo padrão: 253 leads entraram da mesma feira em lote, nenhum com contato ainda enriquecido — por isso **a cobertura do score (`score_coverage`) vai aparecer baixa na maioria**, e a tela precisa deixar isso explícito ("score parcial — falta contato e ramo") em vez de esconder.

Isso confirma: o maior ganho de pontuação hoje na carteira real não vem de mudar pesos, vem de **rodar o enriquecimento de contato e preencher `segment`/`prospect_segment`** nos leads de feira. Vou citar isso como achado no LOTE 1, não é algo que eu mude sozinho.

## 5. Mensagem sugerida por ramo — como será gerada

Reaproveito os dois motores existentes, sem recriar nada:

- `contextualApproach` (`src/modules/crm/approach.ts`) decide o **tipo** de abordagem pelo fato disponível (feira comprovada, inbound, proposta em andamento, recompra, ou segmento/departamento — hoje só reconhece agência/imobiliária/RH).
- `pitchFor` + `PITCHES` (`src/modules/prospecting/pitch.ts`) já dá **argumento + 3 opções de produto + mensagem** por 5 ramos.

Proposta para o LOTE 2: ligar os dois — quando a oportunidade tiver `segment`/`prospect_segment` reconhecido em `PITCHES`, a mensagem da tela nova usa `pitchFor` (mais específica); quando não tiver, cai para `contextualApproach` (mais genérica, mas nunca inventa fato). Nunca promete preço, prazo fixo ou condição — ambos os motores já respeitam isso.

**2 exemplos por ramo diferente** (usando o que já existe, sem inventar):
- Ramo "Indústrias" (já cadastrado): argumento "Material útil para SIPAT e campanhas internas", opções Econômico/Intermediário/Premium, mensagem: "Olá, {empresa}! Tudo bem? Trabalhamos com brindes personalizados para ações internas, SIPAT e campanhas corporativas. Vocês já contam com fornecedor para esse tipo de iniciativa?"
- Ramo não cadastrado em `PITCHES` (ex.: uma revenda agrícola da feira Show Safra): cai para `contextualApproach` com fato "feira" → "Olá! Sou da {minha_empresa}. Vi que a {empresa} participa da {feira}. Montamos kits de estande com brindes personalizados. Posso enviar algumas opções?"

A extensão de `PITCHES` para mais ramos (ex.: agro, varejo, saúde) é trabalho de conteúdo, não de código — vou propor uma lista de ramos a cobrir no LOTE 2 e o Leandro aprova o texto de cada um antes de eu codificar.

## 6. Lotes seguintes propostos

- **LOTE 1** — Tela "Leads novos": contadores clicáveis, "de onde vieram" (feiras/fontes com contagem), clusters de decisão, lista priorizada em cartão (desktop e mobile), painel de detalhe lateral/folha com os dados que já existem (origem, ramo quando houver, contatos, mensagem dos motores atuais). Ainda sem rodar o score para a carteira toda — mostra "sem score (falta contato/ramo)" onde não houver. Prova: screenshots desktop ~1920px e mobile ~390px, teste dos 5 segundos descrito por escrito, typecheck/lint/testes sem regressão.
- **LOTE 2** — Rodar score pra carteira (job ou tela de recálculo), estender `PITCHES` pelos ramos que o Leandro aprovar, ligar `pitchFor`+`contextualApproach`, resumo por feira/fonte com contagem real.
- **LOTE 3** — Sinais/Fila/Central/Funil como fila de decisão: um card, uma ação principal, resto sob demanda; fim dos ~200 cards por coluna e "prioridade 100" geral.
- **LOTE 4** — Ouro só em ação (tirar de filete/aba/rótulo/"Filtrar"/"Salvar"), um filtro por lista, vazios com próximo passo, aviso de WhatsApp desconectado na caixa de entrada, esconder JSON/URL/código crus.
- **LOTE 5** — Mobile cartão nas tabelas que cortam (Funil, Empresas, Canais, Catálogo), selo de herói + checklist de publicação no catálogo, revisão de Operação/Canais, revisão completa desktop+mobile.

Fora desta rodada, explicitamente: coluna nova `activity_description` (decisão pendente do Leandro — ver seção 2), ampliação de `PITCHES` além dos ramos que ele aprovar, qualquer alteração de peso do score.

## 7. O que não muda

Paleta e identidade da v2 (não mexo); regras do avô (5 heróis, sem mínimo, prazo a combinar, preço por orçamento); lógica, banco, permissões e integrações; separação custo×margem; bloqueio de publicação por pendência; estados honestos (WhatsApp/Anúncios/agentes seguem "não conectado"/simulado); ticket e base antiga continuam desconhecidos.

---

**Peço aprovação explícita deste LOTE 0 antes de iniciar o LOTE 1.** Pontos que preciso que o Leandro decida antes do LOTE 1/2: (a) criar ou não a coluna `activity_description`; (b) lista de ramos novos para `PITCHES` além dos 5 já cadastrados; (c) confirmar que não há mudança de peso no score.
