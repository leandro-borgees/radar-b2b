# Busca de leads com contexto de evento e disparo por WhatsApp — Design

## Intenção e porquê

Hoje o dono entra no sistema, aperta um botão de busca em `/sinais` (via `SmartSearch`,
que já existe) e recebe sinais de intenção de compra achados pela IA na web. O que falta
é o passo seguinte: decidir, ali na ficha do sinal, se vale abordar aquela empresa agora,
com um texto já pronto (mas editável) que cite a empresa e, se for o caso, o evento em
que ela participa — e abrir o WhatsApp com um clique pra mandar essa mensagem.

O problema de hoje que motiva a mudança: a mesma empresa, uma vez virada sinal, nunca
mais aparece de novo nas buscas (a chave de deduplicação é permanente). Isso significa
que uma empresa descartada ou ignorada num mês fica invisível para sempre, mesmo que o
dono queira tentar de novo depois. O dono quer o oposto: não repetir no mesmo mês (pra
não poluir a lista todo dia com quem ele já viu), mas poder ver de novo em outro mês.

## Goals

- Botão manual de busca (já existe, `SmartSearch`) continua sendo o gatilho — sem job
  automático rodando sozinho.
- Uma empresa já retornada como sinal no mês corrente não aparece de novo nas buscas
  dentro do mesmo mês civil; ela pode voltar a aparecer a partir do mês seguinte.
- A ficha do sinal mostra, quando o sinal for do tipo "evento" (`kind = 'exhibiting'` ou
  equivalente com `occurs_on`), o nome do evento e, se cadastrado, seu propósito/tipo.
- A ficha do sinal tem um campo de telefone (vazio, editável) e, com um telefone
  preenchido, mostra um rascunho de mensagem sugerido pela IA — citando a empresa e o
  evento quando houver — e um botão "Abrir no WhatsApp" que leva ao `wa.me` com o texto
  (editado ou não) pronto, do jeito que `whatsapp/wa-draft.tsx` já faz hoje para
  conversas existentes.
- Nada é enviado pelo sistema: o disparo é sempre a pessoa, no próprio WhatsApp dela,
  clicando em "Enviar" lá.

## Non-goals

- Envio automático ou agendado de mensagem para um lead novo (isso é cadência, módulo
  já existente, fora de escopo aqui).
- Extrair telefone do site da empresa automaticamente (decisão do dono: campo manual).
- Monitoramento de anúncios (Google/Meta Ads) — fica para depois, tratado à parte.
- Mudar a lógica de aceitar/descartar sinal, o funil ou como um sinal vira oportunidade.
- Buscar fora do fluxo de sinais já existente (sem sistema paralelo de "leads").

## Anti-goals

- Não pode re-sugerir a mesma empresa todo dia dentro do mesmo mês só porque o dono
  ainda não decidiu nada sobre ela (isso reintroduziria o incômodo que motivou a troca).
- Não pode guardar ou usar o campo de telefone digitado na ficha como se fosse um
  contato validado do CRM (é só o necessário para montar o link do WhatsApp).
- Não pode travar a busca nem a ficha quando a IA não tiver provedor configurado ou não
  responder — falha fechada, mas sem erro pra tela (mostra estado vazio, igual já faz
  hoje em `pickProvider`).

## Abordagens consideradas

1. **Estender `/sinais` (escolhida).** Muda a janela de deduplicação para mensal e
   adiciona, na própria ficha do sinal, o contexto de evento, o campo de telefone, a
   mensagem sugerida e o botão de WhatsApp. Reaproveita toda a infraestrutura que já
   existe (`research.ts`, `signals`, `ai-search.ts`, `wa-draft.tsx`). Menor esforço,
   nenhuma tabela nova, e o dono continua numa tela só que ele já conhece.
2. **Módulo novo "Leads"**, paralelo a Sinais, com sua própria tabela e fluxo de busca.
   Descartada: duplicaria toda a lógica de busca/dedupe/aceite que `/sinais` já resolve,
   e criaria duas listas de "empresa que a gente pode abordar" — exatamente o tipo de
   duplicação que a simplificação recente tentou eliminar.
3. **Job diário automático** que roda a busca sozinho e manda um resumo por e-mail ou
   notificação. Descartada por ora: o dono foi claro que quer o controle de apertar o
   botão ele mesmo quando quiser, não receber buscas automáticas; também evita o risco
   de custo de IA rodando sem supervisão todos os dias.

## O que foi decidido

- **Quem usa**: os mesmos papéis que já acessam `/sinais` hoje — `owner`,
  `commercial_manager`, `sales` (ver `COMMERCIAL` em `src/lib/roles.ts`).
- **Em que etapa aparece o contato**: na etapa de sinal "novo", antes de aceitar — o
  dono decide se vale contatar antes mesmo de transformar o sinal em oportunidade.
- **Telefone**: campo manual vazio na ficha do sinal (sem tentativa de extração
  automática). Guardado só enquanto o sinal existir nessa etapa; não vira cadastro de
  contato automaticamente.
- **Anúncios**: fora de escopo deste projeto; será conferido à parte depois.

## O que fica para quem implementar

- **Dedup mensal — não mexe no `dedupe_key`.** `dedupe_key` tem `unique (workspace_id,
  dedupe_key)` no banco (`0010_signals.sql`) e identifica *o mesmo fato* (mesmo tipo,
  empresa e data/descrição) para sempre — isso é correto e não muda. A regra do dono
  ("não repetir a empresa no mesmo mês, pode repetir em outro mês") é outra coisa: é
  sobre não cansar a revisão com a mesma empresa de novo, não sobre o fato em si. Então
  é um filtro adicional, novo, em cima do que já existe — não uma mudança na forma como
  `dedupeKey()` é calculado nem na constraint única:
  - Em `unknown()` (`src/modules/intel/research.ts`), além do filtro atual por
    `dedupe_key`/página, excluir também da lista `fresh` qualquer item cujo nome de
    empresa normalizado (`normalizeName`, já usado ali) já apareça em algum sinal com
    `collected_at` dentro do mês corrente do workspace — não importa o `dedupe_key`
    daquele sinal anterior.
  - Isso é só um filtro de leitura antes de devolver `fresh`; não interfere no `upsert`
    de `storeSignals` nem na constraint única, porque nunca tenta salvar de novo o mesmo
    `dedupe_key` — ele simplesmente não entra em `fresh` outra vez enquanto o mês não
    virar. No mês seguinte, o filtro deixa de bloquear e a empresa pode aparecer de
    novo, inclusive com o `dedupe_key` antigo se o fato achado for idêntico.
  - Definir qual coluna de data usar (`collected_at` existe na tabela; seguir o padrão
    de fuso já usado no projeto, `workspace.timezone`/`today(tz)`, para calcular "mês
    corrente").
- **Contexto de evento**: decidir a consulta exata que liga um sinal (`signals.company_id`
  ou `signals.company_name` quando `kind` indicar evento) a `events`/`participations` —
  hoje a ligação explícita é por `participations.company_id` + `participations.event_id`;
  um sinal pode não ter `company_id` ainda (empresa nova, fora do CRM). Nesse caso, a tela
  mostra o que o próprio sinal já carrega (`description`, `occurs_on`) sem tentar casar
  com um evento cadastrado. Tratar como "sinal de evento" qualquer `kind` das `OCCASIONS`
  ligadas a evento em `src/modules/signals/signal.ts` (não só `exhibiting`) — `sponsor`,
  `organizer`, `fair`, `convention` etc. também têm `occurs_on` e fazem sentido mostrar
  o contexto do evento.
- **Mensagem sugerida**: que provedor de IA chamar (o mesmo `pickProvider` usado na
  pesquisa), qual prompt (citar nome da empresa, e evento/propósito quando houver, no
  tom usado pelos outros rascunhos do sistema), e o que mostrar quando a IA não responder
  (campo de texto vazio, editável manualmente — nunca bloqueia a tela).
- **Campo de telefone e botão de WhatsApp — não reaproveitar `WaDraft` direto.**
  `WaDraft` trava o botão até clicar em "Conferir link da proposta" quando o rascunho
  contém um link `/p/<token>`, e essa checagem (`checkDraftLink`) exige `conversationId`
  ou `opportunityId` — nenhum dos dois existe num sinal novo. Como a mensagem sugerida
  para um sinal nunca vai citar um link de proposta (a proposta só existe depois que o
  sinal virar oportunidade e tiver uma cotação), copiar o padrão simples (textarea
  editável + link `https://wa.me/{telefone}?text=...`) direto na ficha do sinal, sem a
  trava de link de proposta — não chamar `checkDraftLink` aqui.
- **Testes**: cobrir a janela mensal de dedup (empresa reaparece no mês seguinte, não
  reaparece no mesmo mês), o botão de WhatsApp só aparecendo com telefone preenchido, e
  o estado sem IA configurada não quebrando a tela (`npm run test:ui` cobre a tela; testes
  de unidade cobrem a lógica de dedup e de montagem da mensagem).
