# Homologação real da prospecção — pendências de 02/01/2027

Continuação da homologação de 01/01/2027 (30 achados reais, 41 sinais na segunda rodada de 10
consultas). Este documento fecha os itens 2, 3, 7 e 8 pedidos pelo dono; os itens 1, 4, 5 e 6 viraram
código/arquivo, não documentação (ver commits `feat: enriquecimento preliminar de contato...` e
`feat: liga a lista de sinais à execução que a gerou...`).

## 2. LinkedIn indexado — o que realmente aconteceu

As 3 consultas da frente "publicações públicas indexadas do LinkedIn" rodaram e produziram 21 sinais
(1 + 14 + 6), mas **nenhum dos 41 sinais salvos na rodada tem URL em linkedin.com**. A IA, ao
reformular a pesquisa internamente, preservou o operador `site:linkedin.com/posts` em só 1 das 3
consultas (`"novo cargo" "gerente de expansão"`); nas outras duas trocou por palavras-chave soltas
("linkedin" como termo, não como restrição de domínio). O resultado prático veio de portais de
notícia e revista especializada (revistaapolice.com.br, portalradar.com.br) que cobrem os mesmos
fatos de patrocínio/expansão — não de posts do LinkedIn em si.

| Consulta | Achados salvos | Ruído |
|---|---|---|
| `"vamos estar no estande" "2027"` | 1 | Baixo volume, mas nenhuma duplicidade |
| `"somos patrocinadores" "2027"` | 14 | **Maior ruído**: as 14 vêm de só 2 matérias (BRASESUL 2027 e LACTE 2027), cada uma listando patrocinadores — qualidade individual é boa, mas é pouca diversidade de fonte para o volume |
| `"novo cargo" "gerente de expansão"` | 6 | Ruído baixo, fontes diversas (6 matérias distintas) |

## 3. Por que nenhuma oportunidade privada virou Cluster A

A fórmula (`src/modules/intel/rules.ts`) exige `priority >= 70` **e** `fact_level = "confirmed"` com
`source_url` — pontuação alta sozinha não basta (regra pedida pelo próprio dono). Por camada:

- **Pesquisa**: encontrou empresas e eventos relevantes nas 3 frentes; não é o gargalo.
- **Extração**: capturou corretamente empresa + ocasião na maioria dos casos. Achado à parte (bug
  real, não ligado ao motivo do zero A): o campo `score`/`confidence` nunca é preenchido pelo caminho
  de busca na web (`src/modules/intel/research.ts`) — fica sempre null, perdendo até 5 pontos de
  prioridade à toa. A extração via RSS/página já preenche `confidence: 40` por padrão; a busca por
  IA, não. Vale igualar.
- **Evidência**: real limitador. As 39 oportunidades privadas são todas `fact_level = "hypothesis"` —
  nenhuma tem uma declaração em primeira pessoa ("estamos comprando/precisamos de brindes") com fonte
  confiável; são inferências sobre notícia de terceiro (patrocínio, expansão, vaga). A maior
  prioridade privada ficou em 64 — nem chegaria a estourar o corte de 70 mesmo sem a trava de
  evidência.
- **Classificação**: funcionando como projetado. O único sinal que bateu A de verdade (DNIT/ES,
  prioridade 75, `confirmed`) é justamente uma licitação pública — documento oficial com necessidade
  declarada, o único tipo de fonte que hoje chega a "confirmed" nesta amostra.

Conclusão: não é bug de pesquisa/classificação. É que demanda privada inferida de notícia de terceiro
estrutura-se como hipótese, nunca como fato confirmado — e a régua do dono está certa em não deixar
isso virar A sozinho.

## 7. Viabilidade das migrações 0060–0064 (sem aplicar)

| Migração | Conteúdo | Risco |
|---|---|---|
| 0060 | Publicação Facebook/Instagram e resposta a avaliação Google (`social_deliveries`) | Baixo: só alarga constraints existentes (superset dos valores atuais) |
| 0061 | `funnel_stages.key`, `activities.stage_id`, `delivery_destination`, responsável sazonal, aprovação de experimento, `robot_visits` | Baixo: tudo aditivo/nulo; backfill de `key`/`stage_id` é por nome — se a Geobrindes tiver renomeado etapas do funil, essas linhas ficam com `key=null` (sem erro, só sem o recurso novo até ajuste manual) |
| 0062 | Escrita opcional no Google (rascunho Gmail, evento Agenda), `ad_external_campaigns` | Baixo: mesma lógica aditiva de 0060 |
| 0063 | Margem por produto e vigência, `media_reviews`, `post_checks` | Baixo: constraints novas são sempre satisfeitas por linha com campo novo nulo |
| 0064 | `value_origins` em `quote_version_costs` | Mínimo: 1 coluna nova nullable |

**Todas as 5 já são aplicadas e testadas a cada rodada da suíte** (`tests/db-harness.ts` aplica toda
a pasta `supabase/migrations` em PGlite) — os 1649 testes que passam hoje já rodam com elas no ar.
O que falta, e é a real dependência: **não há staging nem homologação real para testar contra o
Supabase de verdade** (RLS com JWT real, gatilhos sob concorrência, tempo de lock em tabela com dado
real) — CLAUDE.md já registra isso. Nenhuma das 5 altera comportamento visível sem a respectiva flag
`ALLOW_LIVE_*` (todas `false` por padrão), então o risco de efeito colateral imediato é baixo mesmo
após aplicar.

**Recomendação de caminho**: quando o dono autorizar, rodar as 5 contra a Geobrindes real dentro de um
bloco `DO ... RAISE EXCEPTION` (desfaz tudo, já é o padrão que o dono definiu para teste em produção),
conferindo especialmente se os nomes reais das etapas do funil batem com o `case` de 0061 antes de
aplicar de vez.

## 8. Melhorias de estratégia de pesquisa (com base nas 10 consultas reais)

1. **Redirecionar orçamento para licitação pública.** É a única fonte que hoje produz `confirmed` —
   se o objetivo é ter mais Cluster A de verdade, mais consultas em `public_purchase` (editais) rendem
   mais do que mais consultas em "demanda explícita" (que, nesta amostra, teve 1–8 achados fracos cada).
2. **LinkedIn indexado: ajustar a instrução ou o objetivo.** Ou reforçar no prompt para nunca abandonar
   o operador `site:linkedin.com/posts` ao reformular, ou assumir que esse canal hoje serve para achar
   cobertura de terceiro sobre o mesmo fato (o que já é útil) e não o post do LinkedIn em si.
3. **Deduplicar por matéria-fonte, não só por empresa**, na frente de patrocínio — 14 sinais de 2
   matérias é tecnicamente correto (14 empresas reais), mas vale um aviso na tela de que vieram da
   mesma fonte, para o dono calibrar quanto confiar em cada um.
4. **Preencher `score`/`confidence` na extração via busca** (hoje sempre null) — ganho pequeno mas
   real de até 5 pontos de prioridade, e deixa a régua consistente com o caminho RSS/página.
5. **Buscar declaração em primeira pessoa, não só cobertura de terceiro**, para ter chance real de
   Cluster A privado — páginas institucionais ("fale conosco", nota de imprensa própria) em vez de só
   notícia/revista de evento.
6. **Orçamento**: o custo real por consulta nesta rodada (~US$0,087) ficou ~50% abaixo da estimativa
   anterior — há espaço para mais consultas por execução dentro do mesmo teto mensal.
