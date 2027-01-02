# Notas de versão

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

**Nada lançado.** Sem tag, push, Preview ou deploy. `package.json` segue 0.1.0. Produção é a 3.7 (`main` em `f5b5f48`), migrations até 0059.

| Versão | Significado | Estado real |
|---|---|---|
| 3.8 conclusão funcional | onda 1 (`76c2d6b`) + onda 2 (commit seguinte) | código, só N1; restam lacunas ([CONFORMIDADE](CONFORMIDADE.md)) |
| 3.9 homologação | — | não realizada |
| 4.0 operação | — | não ativada |

## Novidades
Publicação Facebook/Instagram e avaliações Google por API (OFF); rascunho Gmail e eventos na Agenda (OFF); espelho de campanhas externas; delegação do diretor; correções do cliente no atendimento; funil por chave de etapa e aprovação de experimentos; margem por produto/vigência e sugestão de exceção; revisão humana de mídia e pós-execução; ordenação de kits por IA; imagens otimizadas; retorno de processos; worker concorrente.

## Mudanças de comportamento
- Sem a tabela de emergência, efeitos externos não saem.
- Worker executa até 3 jobs ao mesmo tempo (`WORKER_CONCURRENCY`).
- Experimento em rascunho só inicia com aprovação do dono, já pelo código publicado (a 0061 impõe também no banco).
- Com a 0063: mídia aprovada ou agendada fica retida até revisão ([MIGRACOES](MIGRACOES.md)).

## Limitações
Rascunho sem anexos/thread; diretor não inicia processos; campanha externa não se vincula; comparação de kits fora da página pública; margem por produto fora do briefing/estimativa; pós-execução não consulta provedor nem custo; avaliação apagada não detectada; envio incerto conferido à mão; imagem sem medição; origem por item e imposto calculado ausentes; importação de preço sem validar piso.

## Rollback
Código: voltar ao deploy anterior. Banco: nada a reverter hoje (nenhuma migration nova aplicada); se forem aplicadas, a reversão de cada uma está em [MIGRACOES](MIGRACOES.md).
