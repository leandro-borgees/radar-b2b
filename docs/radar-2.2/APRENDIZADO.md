# Aprendizado — métricas, experimentos e versões

Código: `src/modules/learning/`. Testado só com dados fictícios; sem amostra real e sem fine-tuning.

## Métricas
Resposta, qualificação, proposta e venda, com denominador visível. Abaixo de **30** casos a taxa é tratada como amostra insuficiente; com 30 ou mais, intervalo de 95% (Wilson). Em `/marketing`, atribuição por primeira ou última interação, com o motivo de cada razão indisponível (sem gasto, sem venda, sem custo).

## Experimentos (`/resultados/experimentos`)
Hipótese, variável, métrica, variantes, amostra mínima e elegibilidade (classe, segmento). Atribuição determinística; quem se descadastrou ou está suprimido não entra; a oportunidade não participa de dois experimentos ativos. Padrões: 60 dias, 1.000 atribuições, parada se mais de 10% se descadastrar (a partir de 10 atribuídos). As verificações rodam ao atribuir.

## Versões (`/resultados/estrategia`)
Só **segmentos do ICP** e **pesos do score**. Estados: rascunho, vigente, substituída, revertida, recusada. Restaurar cria uma versão nova; só o proprietário. Prompts, cadências, preços e verba não são versionados aqui e nada muda sozinho.

## Simulador (`/resultados/simulador`)
Cenário atual x proposto, com sensibilidade (intervalo do histórico; sem ele, variação arbitrária de 20%), e reclassificação offline do histórico com outros pesos. Não grava nada e não gasta.

## Exemplos de decisão e limites (ilustrativos, não são resultados)
| Situação | Decisão | Limite |
|---|---|---|
| Variante B com 6 respostas em 12 | esperar | abaixo da amostra |
| Novos pesos levam mais ganhas para a classe A | aprovar como versão e acompanhar | histórico não prova efeito futuro |
| Um segmento converte mais | propor no ICP | pode refletir origem ou época: correlação, não causa |

## Falta
Avaliação da qualidade da IA em casos de teste; conferir o plano semanal com dados reais; recortes por todas as dimensões pedidas.
