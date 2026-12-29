# Simplificação do Radar B2B — design

## Intenção e porquê

O Radar B2B cresceu para 28+ módulos (prospecção, CRM, WhatsApp, anúncios,
site público, estúdio criativo, parceiros, editais, reputação, agentes de
diretor, etc.) antes de qualquer homologação ou uso real. O dono decidiu
voltar ao essencial: o valor do sistema é **entregar uma lista de empresas
com oportunidade pra ele acionar**, não administrar campanha de anúncio,
site público, parceiros de produção ou editais públicos.

Checagem no banco de produção (projeto Supabase "Radar B2B",
`yodayfgscugxkakkmvcp`) antes de decidir: as tabelas dos módulos que
entram no corte estão todas em zero registros (`public_tenders`,
`landing_pages`, `creative_briefs`, `creative_assets`, `partnerships`,
`partnership_referrals`, `director_reports`, `experiments`,
`agent_configs`, `calendar_events`, `competitors` — todas `n=0`). Quem tem
dado real é o núcleo: `companies` (253), `opportunities` (253), `contacts`
(99), `workspaces` (1). Cortar não destrói nenhum dado de uso real.

## Objetivo (goals)

- O sistema entrega uma listagem de empresas com oportunidade (vinda de
  eventos, fontes públicas, prospecção), pronta pra ação.
- A partir da listagem: contato por WhatsApp, montagem de orçamento
  (cotação, preço, margem, kit de produtos com carro-chefe), PDF de
  proposta apresentando a GeoBrindes, e registro do pedido fechado.
- Anúncios (Google Ads, Meta Ads) são criados e geridos fora do Radar,
  nas plataformas originais. O Radar só lê métricas via API (custo,
  cliques, conversão) num painel de acompanhamento, e a IA sugere ajuste
  — nunca cria, pausa ou edita campanha.
- Código mais enxuto: menos módulos, menos tabelas, menos superfície de
  manutenção e de teste.

## Não-objetivos (non-goals)

- Não construir ou manter site público / domínio próprio / cotação
  pública nesta fase.
- Não gerar peça criativa (estúdio), não publicar em rede social, não
  responder avaliação do Google.
- Não gerir editais públicos (PNCP), não classificar parceiro de
  produção, não rodar experimento estatístico nem briefing de diretor
  automatizado.
- Não criar, pausar ou editar campanha de anúncio pela API — só ler
  métrica.

## Anti-objetivos (o que seria falha mesmo funcionando)

- Perder a capacidade de achar lead/empresa com oportunidade — é o valor
  central, não pode ficar mais fraco que hoje.
- Apagar dado real de produção (não há risco identificado hoje, mas a
  exclusão deve conferir de novo, tabela por tabela, antes de rodar).
- Reintroduzir, sem pedido do dono, a complexidade que acabou de ser
  cortada (ex.: voltar a criar campanha pela API "pra ajudar").

## Restrições

- Regras de `AGENTS.md` continuam valendo: falha fechada; segredo nunca em
  chat/log/commit; migração nova é sempre a próxima em sequência (atual
  mais alta: 0064) sem reescrever as aplicadas; nenhum rollback no
  repositório; qualquer `DROP TABLE` em produção precisa de conferência
  de zero registros **na hora de rodar**, não só nesta checagem, e de
  pedido explícito do dono por migração aplicada.
- `main`/produção está na 3.7 (migrações até 0059); a branch `radar-4.0`
  tem código local da 3.8 com migrações 0060–0064 não aplicadas. O corte
  acontece primeiro em código (branch local), sem tocar produção; aplicar
  qualquer migração de remoção em produção é uma decisão separada e
  posterior do dono.
- Português em interface, commits e documentação.

## Abordagens consideradas

1. **Só esconder (reversível)** — tirar do menu e parar de desenvolver,
   manter código e tabelas. Trade-off: código continua grande, mas é
   reversível a custo zero e sem risco. Rejeitada: o dono pediu remoção
   de verdade, e a checagem mostrou que não há dado real em risco.
2. **Remover por completo (código + schema)** — apagar os módulos do
   código-fonte, suas rotas, testes, e sua documentação; depois, numa
   migração nova (0065), `DROP` das tabelas e colunas exclusivas desses
   módulos. **Escolhida.** O dono decidiu remoção de verdade; a checagem
   de dados confirma que é seguro.
3. **Reescrever do zero um app novo e menor** — descartada: há núcleo
   (CRM, prospecção, WhatsApp, sales) funcionando e testado; jogar fora
   tudo custaria muito mais que podar.

## Decisões já tomadas (pelo dono, nesta conversa)

- Lista de módulos a remover: `studio`, `quality`, `site`, `partnerships`,
  `tenders`, `retention`, `reactivation`, `learning`, `director`,
  `reputation`, `seasonal`, `meetings`, `connectors`, `skills`,
  `processes`, `attendance`.
- Lista de módulos que ficam, intactos: `prospecting`, `signals`,
  `radar`, `intel`, `companies`, `contacts`, `crm`, `scoring`,
  `whatsapp`, `sales`, `kits`, `materials`, `production`, `ai`,
  `assistant`, `alerts`, `health`, `reports`, `setup`, `maintenance`,
  `privacy`.
- Módulos que mudam de função (simplificam, não somem): `ads` perde
  criação/execução de campanha e vira leitura de métrica; `marketing`
  perde o agente de recomendação de tráfego e fica só atribuição/relatório;
  `cadence` mantém só a sequência de follow-up (D0/D3/D7...) que já tinha.
- A remoção é de código e de dado (não só esconder).
- **Escopo exato do `ads` depois do corte:** fica só conexão com a conta
  (`oauth.ts`, `account.ts`, `connections.ts`) e leitura de
  métrica/sugestão da IA (`metrics.ts`, `analysis.ts`, `recommend.ts`).
  Sai tudo que cria, publica, gerencia ou recebe lead de campanha:
  `executor.ts`, `publish.ts`, `send.ts`, `leads.ts`, `lead-intake.ts`,
  `form.ts`, `funnel.ts`, `audience.ts`, `placements.ts`,
  `reservation.ts`, `proposals.ts`, `studio-piece.ts`, `conversions.ts`,
  `conversion-payloads.ts` (nomes de arquivo a conferir contra o código
  atual; a lista é a intenção, não um inventário fechado).
- **`intel`:** concorrentes e calendário de eventos (`competitors.ts`,
  `competitor-watch.ts`, `calendar.ts` e as tabelas `competitors`,
  `calendar_events`) saem junto com o corte, pelo mesmo motivo dos
  outros módulos removidos — são tabelas zeradas, feature não usada.
  `intel` fica só com o que alimenta a busca de oportunidade em si
  (fontes, varredura, agentes `market`/`research` olhando sinais).

## O que fica a cargo de quem for construir

- Levantamento exato de qual arquivo, rota, tabela, coluna, RLS, job,
  agente e teste pertence só a cada módulo removido (alguns módulos
  compartilham tabela ou coluna com o núcleo — ex.: colunas de
  `companies`/`signals` usadas por `learning` — exige checar o
  acoplamento real antes de apagar coluna; é levantamento técnico, não
  decisão do dono, e pode ser feito como parte do passo 1 abaixo).
- Checar se `cadence` depende de código de módulos cortados (`attendance`,
  `meetings`) pro envio/gatilho; se depender, extrair só a parte usada
  antes de apagar o resto do módulo de origem.
- Ordem seria: (1) remover código e testes dos módulos cortados, menu e
  rotas, inclusive o levantamento de acoplamento acima; (2) rodar
  lint/typecheck/test pra achar toda referência quebrada; (3) escrever a
  migração 0065 de `DROP` como entregável desta fase (critério de
  "pronto" inclui a migração escrita), mas só aplicá-la em produção com
  pedido explícito do dono, conferindo de novo contagem zero em cada
  tabela antes do `DROP`.
- Reescrever `ads` como módulo de leitura: decidir o adaptador de leitura
  de métrica por provedor (Google Ads API, Meta Marketing API — mesmas
  credenciais hoje pensadas pra campanha, só que usadas em modo leitura).
  Esse desenho fica para um design à parte quando chegar a vez.
- Atualizar `README.md`, `AGENTS.md` e os docs de `docs/radar-4.0/` pra
  refletir o novo escopo (muita coisa lá descreve módulos que deixam de
  existir).
