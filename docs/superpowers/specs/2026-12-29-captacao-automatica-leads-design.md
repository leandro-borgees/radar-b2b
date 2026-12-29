# Captação automática de empresas por CNAE/segmento/cidade — Design

## Intenção e porquê

O documento "Estratégia nacional de prospecção B2B" (enviado pelo dono em 29/12/2026) descreve um "Motor de Oportunidades" de 12 etapas. Ao conferir o código, boa parte já existe: score 0–100 e classe A/B/C (`scoring/score.ts`), permissão/opt-out/cadência de WhatsApp (`whatsapp/eligibility.ts`), enriquecimento por CNPJ via Minha Receita e cadastro (`prospecting/register.ts`), e até uma busca manual por CNAE+UF+cidade já pronta em `/empresas/localizar`. O que falta, e é o que o dono pediu pra começar: tornar essa busca **automática e diária**, guiada pela matriz de segmentos prioritários (A/B/C) e pela distribuição geográfica que o documento já define, numa tela própria de revisão — sem reaproveitar `/sinais`, que é pensado em cima de um fato descoberto (ex.: "vai participar de um evento"), não em "essa empresa existe e bate com nosso perfil".

## Goals

- Todo dia, sem clique do operador, o sistema varre a base aberta do CNPJ (Minha Receita) por combinações de CNAE+UF+cidade cadastradas, registrando até 30 empresas novas por dia numa fila própria de revisão.
- Cada empresa capturada chega com uma prioridade simples (herdada do segmento/região que a trouxe), pra a lista já nascer ordenada.
- Empresa já cadastrada, duplicada ou protegida nunca aparece na fila como "nova" (reaproveita as regras que `registerCompanies` já tem).
- O operador decide o que fazer com cada empresa da fila (ela não dispara nada sozinha) — só marca como revisada/descartada ou segue pro cadastro normal da empresa.

## Non-goals

- Não substitui nem muda `/sinais`, `/empresas/localizar` (continua existindo pro uso manual) nem o funil de oportunidades/score que já existe.
- Não envia mensagem, não cria oportunidade e não contata ninguém sozinho — é só descoberta e priorização.
- Não implementa o score 0–100 completo (`scoring/score.ts`) pra essas empresas; usa só a prioridade A/B/C do segmento como critério de ordenação.
- Não cobre a validação/matriz de permissão de WhatsApp (isso já existe e só entra em jogo quando a empresa vira contato de verdade).

## Anti-goals

- Nunca disparar a varredura com uma CNAE/cidade que não esteja marcada como ativa pelo dono.
- Nunca estourar o limite de 30 empresas novas por dia por workspace, mesmo que vários alvos CNAE/cidade rendam resultado no mesmo dia.
- Nunca travar a execução diária por um alvo que falhar (API fora do ar, cidade não encontrada no IBGE): pula esse alvo e segue pros outros, registra o erro.

## Restrições

- Fonte de dados: API pública Minha Receita, sem chave, sem garantia de disponibilidade — já há tratamento de 202/429/408 em `prospecting/receita.ts`; a varredura diária reaproveita esse código, não reimplementa.
- Falha fechada: workspace em pausa de emergência não roda a varredura (mesmo padrão de `holdIfPaused` já usado nos outros jobs).
- Migração nova: 0067 (a 0066, telefone do sinal, já existe no repo e já foi aplicada em produção), aditiva, sem reescrever nada.
- PT-BR em interface, mensagens e commits.

## Abordagens consideradas

1. **Reaproveitar `/sinais` como destino.** Descartada: misturaria "fato descoberto" com "empresa que bate com o perfil", confundindo as duas naturezas de informação na mesma tela.
2. **Fila própria sobre `companies` com colunas novas** (`prospect_status`, `prospect_score`) + tela "Empresas para prospectar". Escolhida: reaproveita `registerCompanies` (já evita duplicar/reativar empresa protegida), não precisa de tabela nova pra guardar a empresa em si, e a tela fica isolada do resto do CRM.
3. **Tabela paralela só pra "achados pendentes", sem tocar `companies`.** Descartada por ora: duplicaria a lógica de dedupe/match por CNPJ que `registerCompanies` já resolve bem; a empresa só vira "real" (`companies`) depois de revisada, o que exigiria uma segunda etapa de promoção sem ganho claro nesta fase.

## O que foi decidido

- **Tela própria**: "Empresas para prospectar" (`/empresas/prospectar`), separada de `/sinais`. [confirmado pelo dono]
- **Volume**: até 30 empresas novas por dia por workspace. [confirmado pelo dono]
- **Disparo**: automático, via worker (`src/modules/prospecting/jobs.ts`, registrado em `src/worker/tick.ts`), seguindo o mesmo padrão de `radar/jobs.ts` (`schedule()` enfileira um job por workspace por dia, com `dedupeKey` pelo dia, respeitando pausa de emergência). [minha decisão de arquitetura — já é o padrão do projeto para job diário]
- **Onde mora a configuração de alvos**: tabela nova `prospect_targets` (workspace_id, segmento, prioridade A/B/C, cnae, uf, cidade, peso, ativo, último uso) — dado de configuração, não de código, editável sem deploy. [minha decisão]
- **Prioridade da empresa capturada**: herdada da prioridade do alvo que a trouxe (A=100, B=60, C=30), gravada em `companies.prospect_score` no momento da captura; a tela ordena por esse score, depois por data de captura. Não usa o motor de score 0–100 de oportunidade. [minha decisão]
- **Rotação dos alvos**: cada execução ordena `prospect_targets` ativos por `last_run_at` (nulo primeiro), processando um alvo por vez até atingir 30 empresas novas no dia ou esgotar os alvos; atualiza `last_run_at` a cada alvo processado, pra todo alvo ser visitado ao longo dos dias, não só os primeiros. [minha decisão]
- **CNAEs do seed inicial**: levantei um ponto de partida a partir do que já é conhecimento geral de CNAE brasileiro — **não validado com o dono**:
  - Agências de eventos e marketing (prioridade A): 7319-0/02 (promoção de vendas), 8230-0/01 (organização de feiras, congressos, exposições e festas).
  - Tecnologia (prioridade A): 6201-5/01, 6202-3/00 (desenvolvimento de programas de computador).
  - Construtoras (prioridade A): 4120-4/00 (construção de edifícios).
  - **Ficam de fora do seed inicial, por não se reduzirem a um CNAE só**: "Indústrias" (dezenas de CNAEs possíveis na seção C) e "Redes de franquias" (franquia é modelo de negócio, não CNAE). O dono completa esses depois, editando `prospect_targets` diretamente (sem UI nesta primeira entrega — é SQL/seed, como as migrações de dados que já existem no projeto).
  - Cidades: as mesmas da seção 4 do documento (São Paulo, Campinas, Ribeirão Preto, Belo Horizonte, Rio de Janeiro, Vitória, Curitiba, Joinville, Florianópolis, Porto Alegre, Caxias do Sul, Salvador, Recife, Fortaleza, Natal, João Pessoa, Brasília, Goiânia, Cuiabá, Campo Grande, Manaus, Belém, Palmas), cruzadas só com os 3 CNAEs de prioridade A acima no seed inicial.

## Decisões adicionais (revisão do builder check)

- **Empresa `prospect_status='new'` aparece nas duas telas**: tanto em `/empresas/prospectar` quanto no CRM geral (`/empresas`) — é uma `company` de verdade desde a criação, só com uma fila adicional de revisão. Intencional, não é bug.
- **Corte no meio de uma página de resultado**: quando uma página de `search()` (até 50 empresas) somada ao que já foi capturado no dia ultrapassa a cota de 30, trunca `created` nas que cabem no restante da cota, descarta o resto da página sem persistir nada, e não busca a próxima página nem os alvos seguintes neste ciclo. No dia seguinte, o alvo recomeça do zero (sem cursor salvo) — é o comportamento mais simples e compatível com "cada execução é um ciclo novo".
- **`search()` devolvendo `{ job: string }`** (busca ampla que não terminou dentro do orçamento de tempo): tratado como falha desse alvo nesta execução — pula e segue pro próximo, sem persistir o token (não há coluna pra isso em `prospect_targets`). No ciclo seguinte, o alvo tenta de novo do zero.
- **`cityCode()` lançando erro** (cidade não encontrada no IBGE): try/catch por alvo, loga o erro e segue pros outros alvos — nunca desativa o alvo sozinho (`ativo` só muda por ação humana).

## Decisões do dono (depois do builder check)

- **Seed de CNAEs não validado**: ok rodar com os 3 CNAEs de exemplo acima; o dono revisa e ajusta a lista depois, sem precisar parar o sistema.
- **`prospect_targets` não aceita duplicata**: constraint única em `(workspace_id, cnae, uf, cidade)` — tentar cadastrar o mesmo alvo duas vezes falha, não duplica silenciosamente.
- **`registerCompanies` retornando `duplicate`** (nome igual, sem CNPJ pra confirmar que é a mesma empresa): registrar um aviso de log (mesmo padrão de `console.error` já usado em `registerCompanies` para falhas leves), com nome e CNPJ da empresa candidata — não cria tabela nem tela nova pra isso, só fica visível nos logs do worker pra quem quiser investigar depois.

## O que fica para quem implementar

- Migração 0067: tabela `prospect_targets` (`unique (workspace_id, cnae, uf, cidade)`, com RLS seguindo o mesmo padrão de `private.apply_rls` usado em `signals` — papéis `COMMERCIAL` pra leitura e escrita — e entrada na matriz de RLS, por ser tabela nova) + colunas aditivas em `companies` (`prospect_status text check in ('new','reviewed','dismissed')`, `prospect_score int`, `prospect_found_at timestamptz`, todas nullable — `null` significa "não veio da captura automática").
- `src/modules/prospecting/discover.ts`: função pura/orquestradora que recebe os alvos ativos ordenados, chama `search()`/`cityCode()` de `receita.ts`, filtra pelas regras que `registerCompanies` já aplica (pula existente/duplicada/protegida), grava só as `created` com `prospect_status='new'` e `prospect_score` do alvo, para no limite de 30/dia.
- `src/modules/prospecting/jobs.ts`: `schedule()` (um job por workspace por dia, padrão de `radar/jobs.ts`) + handler que chama `discover.ts`; registrar em `src/worker/tick.ts`.
- `/empresas/prospectar` (nova página, papéis `COMMERCIAL`): lista `companies` com `prospect_status='new'`, ordenada por `prospect_score desc, prospect_found_at desc`; cada linha com nome, cidade, segmento/CNAE, botões "Marcar como revisada" e "Descartar" (uma server action simples, sem IA, sem mensagem — isso já existe pro resto do CRM quando o operador clicar na empresa).
- Seed inicial de `prospect_targets`: aplicar os CNAEs/cidades listados acima via uma migração de dados (ou `execute_sql`, a critério do dono) — marcados explicitamente como ponto de partida a revisar, não como verdade definitiva.
- Testes: `discover.ts` com um `fakeDb`/fake `search()` cobrindo (a) respeita o limite de 30/dia mesmo com vários alvos rendendo resultado, (b) empresa já existente/protegida nunca vira "new", (c) alvo que falha (erro de rede, cidade não encontrada) não interrompe os alvos seguintes, (d) rotação por `last_run_at` visita alvos diferentes em execuções sucessivas. Cobertura de tela via `test:ui` para `/empresas/prospectar`.
