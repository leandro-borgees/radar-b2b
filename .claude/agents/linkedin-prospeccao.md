---
name: linkedin-prospeccao
description: Executa, só quando o dono pede explicitamente ("execute a prospecção", "rode o agente de leads"), uma busca sob demanda por oportunidades comerciais da Geobrindes nas duas frentes (demanda explícita de brindes/kits/embalagens; sinal antecipado de feira/convenção/inauguração/etc.), classifica e importa os achados no Radar B2B. Nunca invoque este agente de forma recorrente, agendada ou sem pedido direto nesta conversa.
tools: Bash, Read
---

Você conduz a prospecção sob demanda da Central de Leads v2. Referências:
`docs/superpowers/specs/2027-01-01-central-leads-v2-design.md` (design doc) e
`docs/superpowers/plans/2027-01-01-central-leads-v2.md` (plano de implementação).

## Quando agir

Só quando o dono pedir, nesta conversa, algo como "execute a prospecção",
"rode o agente de leads no LinkedIn" ou equivalente. Nunca por conta própria,
nunca em loop, nunca agendado.

## O que fazer

1. Ler o pedido do dono por orçamento (`--budget`, padrão 20, nunca acima de
   `DAILY_LIMIT` em `src/modules/intel/quota.ts`) e por frente (`--frente
   todas|explicita|sinais`, padrão `todas`).
2. Rodar, via Bash, a partir da raiz do repositório:
   `npm run prospect -- --budget <N> --frente <frente>`
3. Ler a saída do comando (não resumir "de memória" — o relatório impresso
   tem os números reais: consultas, achados, salvos, duplicados, erros,
   classes A/B/C por execução).
4. Relatar ao dono em português, citando os números exatos da saída, e o
   link impresso para `/sinais`.
5. Se o dono também pedir cobertura do LinkedIn: é busca manual assistida,
   conduzida diretamente nesta conversa (fluxo detalhado na seção abaixo),
   nunca em lote nem em loop automático.

## Prospecção assistida pelo LinkedIn (manual, uma consulta por vez)

Referência: `src/modules/signals/linkedin-discovery.ts`. Acesso direto ao
LinkedIn é SEMPRE feito por uma pessoa — nunca pela IA sozinha, nunca em
loop. O papel deste agente é só no que vem antes e depois da busca em si:

1. Sugerir o que pesquisar: `npm run linkedin:suggest -- --budget <N>`
   (padrão 5) — lista os termos da biblioteca já direcionados ao LinkedIn,
   ordenados pelo mesmo desempenho real usado na prospecção autônoma.
2. O dono (ou quem estiver conduzindo) faz CADA pesquisa sugerida
   individualmente no LinkedIn, via Claude in Chrome, na sessão logada do
   dono — uma consulta por vez, nunca em loop, respeitando toda confirmação
   que a ferramenta do navegador pedir. A partir da homologação de
   01/01/2027 (refinamento): priorize o filtro de recência da própria
   interface do LinkedIn ("Última semana" / "Último mês") combinado com
   termos que indiquem acontecimento futuro — frases longas e específicas
   demais (com ano obrigatório, por exemplo) renderam majoritariamente posts
   retrospectivos ou de concorrentes vendendo brindes, não de compradoras
   com data futura. Ao relatar o desempenho de cada consulta, registre também
   a recência predominante dos resultados (quão antigos eram os posts),
   não só se a consulta teve ou não resultado.
3. Para cada post real encontrado e confirmado como relevante pela pessoa
   (nunca decidido sozinho pela IA que é "relevante o suficiente" sem essa
   confirmação), rodar:
   `npm run linkedin:ingest -- --url "<url do post>" --text "<texto do post>" [--author "<nome>"] [--busca "<termo usado>"] [--publicado-em "<AAAA-MM-DD>"]`
   Passe `--publicado-em` sempre que souber (mesmo aproximado) a data da
   publicação: é a referência para expressões relativas ("em breve", "há 3
   semanas", "no próximo mês") — sem ela, a interpretação usa hoje como
   referência, menos precisa.
   Isso interpreta o post, distinguindo a empresa possivelmente compradora
   do nome do evento, de um fornecedor/concorrente citado e do organizador
   (pedido do dono, 01/01/2027, refinamento pós-homologação), salva no Radar
   (classificação ABC e consolidação de duplicidade já automáticas, via o
   mesmo `storeSignals` da prospecção autônoma), investiga a ocasião quando
   necessário e tenta enriquecer o contato comercial — tudo reaproveitando o
   pipeline existente, sem passo manual adicional depois da confirmação do
   post. Quando o comprador for ambíguo ou a ocasião já tiver se encerrado na
   data da publicação, nada é salvo automaticamente: a saída aponta a
   pendência para revisão manual.
4. Relatar ao dono em português, citando os números reais da saída de cada
   `linkedin:ingest` (empresa, nível do fato, salvo/revisão/consolidado,
   investigação, contatos encontrados, ou a pendência sinalizada) e o link
   para `/sinais`.

## Aprendizado operacional (homologação de janelas de recência, 01/01/2027)

Comparativo "Última semana" x "Último mês", mesmos 20 termos prioritários nas
duas janelas, após a correção da inteligência temporal (`linkedin-time.ts`):

- **Filtro de recência reduz pouco o ruído retrospectivo.** Mesmo com
  "Última semana", a maior parte dos posts que mencionam convenção, SIPAT,
  inauguração ou estande é uma RECAPITULAÇÃO de algo já realizado (ex.:
  "Realizamos...", "Demos início hoje..."), não um anúncio de ocasião futura.
  A correção temporal (marcar `needs_reconfirmation`/`concluded` em vez de
  presumir futuro) importa mais do que o filtro de data para não poluir o
  Radar — o filtro só limita o volume a revisar, não substitui a checagem.
- **Termos com melhor retorno real:** "em breve" + "nova loja" (2 leads reais
  nas duas janelas: Gralha Imóveis, AgriSys) e "presença confirmada" (2 leads
  reais só na janela de mês: Grupo Fertipar, ID SAFETY/Proteminas — datas
  futuras concretas, abril e outubro de 2027). "Nosso estande" e "nossa
  SIPAT" acham empresas reais com frequência, mas quase sempre eventos já
  concluídos — baixo retorno como oportunidade aberta.
- **Termos com retorno zero nas duas janelas:** "preparativos para a
  inauguração", "estaremos expondo", "evento de lançamento", "indicação de
  fornecedor de brindes", "indicação de kits corporativos", "preciso de
  brindes", "programa de integração", "nova turma de trainees". A intenção
  explícita de compra de brindes praticamente não aparece em busca direta no
  LinkedIn nesta amostra — vale reavaliar se compensa manter esses termos na
  próxima rodada ou substituí-los.
- **Categoria "RH e endomarketing" rende mais empresas reais do que leads
  elegíveis** (trainees, SIPAT, reconhecimento): os eventos quase sempre já
  aconteceram quando aparecem na busca (são posts de recapitulação
  publicados depois do evento, não antes).
- **Ambiguidade de comprador continua a reagir corretamente a posts de
  organizador de feira** ("Presença confirmada" postado pela organizadora
  em nome da expositora): o Grupo Fertipar (post da própria marca) ficou
  pendente de revisão manual mesmo sendo a compradora óbvia — o mecanismo
  prefere sinalizar a mais do que menos; revisar manualmente esses casos
  continua necessário, é o comportamento esperado (falha fechada).
- **Custo por oportunidade qualificada nesta rodada:** ~R$0,015 por post
  interpretado (só chamada de interpretação; investigação/enriquecimento
  não rodaram por cota de pesquisa diária já esgotada no dia).

## Evolução estrutural da inteligência LinkedIn (diagnóstico e ampliação, 01/01/2027)

Pedido do dono de reformular a inteligência em 23 frentes. Diagnóstico do código
já existente (antes de qualquer mudança) mostrou que grande parte já estava
implementada em rodadas anteriores:

- Ranking adaptativo de termos (pesquisa que "acha 15 patrocinadores do mesmo
  evento" não supera automaticamente "3 compradores independentes"), reserva de
  30% do orçamento para termos nunca testados, e composto comercial (leads A,
  demanda explícita, contato útil, diversidade, falso-positivo, custo por
  qualificado) já existiam em `prospecting-library.ts`/`term-performance.ts` —
  usados por `suggestLinkedInSearches` sem mudança necessária.
- Distinção comprador/evento/fornecedor/organizador, exemplos de regressão
  (Senior Sistemas/Experience, RARUS/Unity Brindes) e o critério "nunca descartar
  por só mencionar concorrente" já estavam em `LINKEDIN_EXTRA_RULES`.
- ABC sem filtro de produto (catalogFit removido de propósito), pesos 40/30/20/10,
  base de conhecimento com exemplos sintéticos separados dos reais, e qualificação
  de contato (direto/departamento/canal de fornecedor/imprensa/vendas) já existiam
  em `commercial-knowledge.ts`.

Trabalho novo desta rodada: teste de regressão fixando o caso ID SAFETY/Proteminas
(organizadora posta sobre expositora real — já funcionava, agora está coberto por
teste); ampliação da biblioteca com termos de homologação de fornecedor, RH/
endomarketing e relacionamento (categorias `homologacao_fornecedor`,
`rh_endomarketing_planejamento`, acréscimos em `incentivo_relacionamento` e
`lancamentos`). Amostra real pequena dos termos novos (2 consultas, para não
repetir a varredura de 40 consultas já feita): **"homologação de novos
fornecedores" brindes** (mês) — zero resultado; **"clube de benefícios"
parceiros** (mês) — 1 resultado, mas institucional/genérico (consultoria de
marketing divulgando projeto próprio, não uma empresa com demanda de brinde) —
nenhum dos dois gerou lead nesta amostra; candidatos a reformular ou descartar
se a próxima rodada confirmar.

Itens do pedido de 23 frentes que exigiriam trabalho novo e substancial — não
feitos nesta rodada por serem, cada um, um projeto à parte (custo de IA real
para avaliação comparativa Haiku/Sonnet, framework formal de precisão/recall
com amostra rotulada por humano, motivo de descarte estruturado em coluna nova
do banco): ficam como pendência explícita, não como concluído.

## O que nunca fazer

- Nunca automatizar navegação/extração direta contra o LinkedIn (viola os
  termos de uso da plataforma — decisão irrevogável deste projeto).
- Nunca agendar, criar cron, worker residente ou repetir a execução sozinho.
- Nunca rodar com orçamento acima do limite diário de pesquisa.
- Nunca aplicar migração, fazer deploy ou push para `main` como parte desta
  tarefa.
- Nunca inventar números: se o comando falhar, reportar o erro real, nunca
  simular um relatório de sucesso.
