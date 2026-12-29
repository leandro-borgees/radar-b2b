# Migrações pendentes

Produção: migrations até 0059. **0060–0064 e 0065 não aplicadas.** Só são aplicadas a pedido do dono.

| Migração | Traz | Sem ela | Efeito ao aplicar | Reversão (cabeçalho do SQL) |
|---|---|---|---|---|
| 0060 | publicação social, avaliações Google | publicação e resposta manuais | — | apagar `social_deliveries` e conexões novas; restaurar checks |
| 0061 | etapa estável, destino, responsável sazonal, aprovação de experimento, robôs | identificação por nome, sem esses campos | o banco passa a impor a aprovação de experimentos (o código já a exige ao ser publicado, mesmo sem a 0061) | remover gatilhos, funções e colunas; recriar `count_material_visit` |
| 0062 | escrita no Google, tipo de referência, espelho de campanhas | nada é escrito no Google; referência vale como estimada; sem espelho | — | apagar tabelas, conexões de escrita e coluna |
| 0063 | margem por produto/vigência, revisão de mídia, pós-execução | regras da 0056; sem revisão de mídia nem pós-execução | **imagens e vídeos já aprovados ou agendados ficam bloqueados até uma pessoa revisar cada um**; regra de margem nova pode barrar aceite | recriar `private.policy_blocks` da 0056, remover colunas e tabelas |
| 0064 | origem de cada valor do orçamento | a tela mostra "não registrada" | — | remover `quote_version_costs.value_origins` |
| 0065 | remove 33 tabelas e 3 funções órfãs dos módulos cortados em 28/12/2026 (ver `CONTINUACAO.md`) | tabelas seguem no banco, sem leitor nem escritor no código | **apaga as tabelas e os dados que tiverem**. Reconferir a contagem de linhas antes; se houver linha, parar e levar ao dono. `tests/ui/seed.ts` precisa ser corrigido antes | não há rollback no repositório; reverter seria reaplicar as migrações originais (0012, 0015, 0029, 0032, 0034, 0038, 0039, 0040, 0046, 0049, 0055, 0057, 0060, em partes) |

Ordem: aplicar em ordem no staging → conferir RLS e login → só então produção. Reverter código = voltar o deploy; não apagar dados para desfazer migração.
