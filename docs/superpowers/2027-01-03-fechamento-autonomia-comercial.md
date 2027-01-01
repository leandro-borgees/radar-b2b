# Fechamento do fluxo de autonomia comercial — 03/01/2027

Pedido do dono: fechar o fluxo de autonomia comercial do agente (investigação automática,
reclassificação automática, deduplicação real, aprendizado operacional, LinkedIn programático,
requalificação dos 9 sinais prioritários) e, depois, rodar uma nova prospecção completa comparando
com a homologação anterior (41 sinais, 10 consultas).

## O que foi implementado (itens 1–5)

1. **Investigação complementar automática.** `autoInvestigate` roda ao final de `runProspecting`,
   sobre os sinais dessa própria rodada (`selectForInvestigation`): B perto de A (prioridade 55–69),
   demanda explícita (`ad_lead`), ocasião futura com boa compatibilidade (`score >= 60`) ainda não
   confirmada, ou evidência promissora mas incompleta. Limite: `min(5, 15% do orçamento)` — nunca
   investiga todo mundo. O botão "Investigar mais" continua disponível em `/sinais` para o dono pedir
   fora dessa rotina.
2. **Reclassificação automática.** `reclassifyAfterConfirmation` (em `service.ts`) só age quando a
   investigação confirma a ocasião (`occasionConfirmed: true`, via um bloco estruturado que a IA
   agora devolve ao final do texto de confirmação) **e** o sinal ainda está aberto (`new`/
   `needs_review`). Atualiza `fact_level`, `occurs_on`, `source_url`, evidência e prioridade,
   registrando no histórico a classificação anterior. Decisão comercial manual (aceito/descartado)
   nunca é tocada — é o mesmo gate (`transition`/`OPEN`) do resto do módulo.
3. **Deduplicação por oportunidade, de verdade.** Antes, um sinal parecido de outra fonte só ganhava
   um link extra no *novo* sinal, criando dois registros para a mesma oportunidade. Agora
   (`storeSignals`), quando a ocasião ainda não tem decisão manual, a evidência nova é **consolidada**
   no sinal já existente — uma única oportunidade, várias fontes, nunca um segundo sinal. Se o sinal
   antigo já foi aceito ou descartado, o comportamento antigo (referência cruzada) é mantido, para
   nunca sobrescrever uma decisão sem justificativa.
4. **Aprendizado operacional.** `pickTerms` agora aceita o desempenho real por termo (achados,
   consultas, rendimento) e prioriza quem rendeu de fato — termos com 2+ consultas e zero achado
   salvo vão para o fim da fila. 30% do orçamento fica reservado para termos nunca testados
   (exploração), para a operação nunca ficar presa nas mesmas poucas consultas.
5. **LinkedIn validado por código, não só por instrução.** Toda consulta `site:linkedin.com` agora
   passa por `tagItem` (novo gancho em `runResearch`) que confere o domínio real da fonte antes de
   salvar: um resultado fora do domínio pedido é marcado no próprio texto como "busca complementar",
   nunca contado como achado do LinkedIn — isso é checado em código, não depende de o modelo seguir
   a instrução do prompt.

Testes: suíte completa verde (ver rodada abaixo), lint limpo, typecheck limpo.

## Item 6 — requalificação real dos 9 sinais prioritários

Rodada controlada (script de uso único, somente leitura + escrita pontual autorizada pelo próprio
pedido, apagado depois de rodar) contra a Geobrindes real, 03/01/2027:

| Empresa | Antes | Depois | Resultado |
|---|---|---|---|
| Atlantica Hospitality | hypothesis, prioridade 64 (B) | confirmed, prioridade 70 (**A**) | Ocasião confirmada (LACTE 2027, 22/02) por imprensa do setor; patrocínio ainda sem fonte oficial direta |
| Accor | hypothesis, 64 (B) | confirmed, 70 (**A**) | Idem — LACTE 2027 |
| Onfly | hypothesis, 64 (B) | confirmed, 70 (**A**) | Idem |
| VOLL | hypothesis, 64 (B) | confirmed, 70 (**A**) | Idem |
| Paytrack | hypothesis, 64 (B) | confirmed, 70 (**A**) | Idem |
| Copastur | hypothesis, 64 (B) | confirmed, 70 (**A**) | Idem — achou canal comercial direto (telefone + formulário) |
| Fibrasa | hypothesis, 39 (C) | confirmed, 45 (C) | Ocasião confirmada (inauguração março/2027), mas sem score/fonte oficial suficiente para subir mais — corretamente não forçado a A |
| Rede Wellness Club | hypothesis, 47 (C) | — | **Bloqueado: cota diária de IA esgotada** |
| Mercos | hypothesis, 52 (B) | — | **Bloqueado: cota diária de IA esgotada** |

6 sinais passaram de B para **Cluster A real** — com base em confirmação de fonte de imprensa do
setor (datas e patrocínio do LACTE 22 corroborados por mais de um veículo), não por forçar a
classificação. Nenhum teve `score` ou intenção de compra declarada: a promoção veio inteiramente da
ocasião confirmada + evidência existente, como pedido no item 1 do fechamento.

As duas últimas empresas (Rede Wellness Club, Mercos) não puderam ser investigadas porque a cota
diária de busca paga da operação (mesma trava que protege todo o resto do sistema) já havia sido
consumida pelas 7 chamadas anteriores desta própria rodada mais a prospecção de homologação do dia
01/01. Isso é a trava funcionando como projetada — não um bug —, mas significa que:

## Pendência: nova rodada completa de prospecção

O pedido seguinte do dono — rodar uma prospecção completa com a biblioteca inteira, comparar com os
41 sinais da homologação anterior, auditar os leads A, medir indicadores de desempenho e entregar
CSV — **não pôde ser executado nesta sessão**: a cota diária de IA da operação já está esgotada pelo
trabalho real feito acima (investigação complementar das 9 empresas). Rodar agora sem querer
resultaria em uma prospecção interrompida cedo (`stoppedReason: "quota"`), o que não serviria para
comparação nenhuma — e forçar a cota sem autorização do dono violaria a regra de falha fechada do
próprio projeto.

**Recomendação:** esperar a virada do dia (cota diária reseta por operação, fuso America/Sao_Paulo)
e rodar a prospecção completa nessa janela nova, com o orçamento que o dono autorizar. Essa sessão
fica pronta para isso assim que autorizado.
