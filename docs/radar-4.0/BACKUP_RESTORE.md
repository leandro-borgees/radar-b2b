# Backup, restauração e migrations

**Nenhum backup verificado, nenhuma restauração feita, RPO/RTO não medidos, sem staging.** BLOQUEADO EXTERNO. O procedimento proposto (não testado) está em [BACKUP_RESTORE 2.2](../radar-2.2/BACKUP_RESTORE.md); na conferência de migrations, usar até a última aplicada (hoje 0059), não 0021.

Produção: migrations até 0059. **0060–0063 não aplicadas.** Pela especificação (seção 06/11) não devem ser promovidas sem backup, restauração e staging, salvo decisão expressa do dono (como já ocorreu antes).

| Migração | Traz | Sem ela | Efeito ao aplicar | Reversão (cabeçalho do SQL) |
|---|---|---|---|---|
| 0060 | publicação social, avaliações Google | publicação e resposta manuais | — | apagar `social_deliveries` e conexões novas; restaurar checks |
| 0061 | etapa estável, destino, responsável sazonal, aprovação de experimento, robôs | identificação por nome, sem esses campos | o banco passa a impor a aprovação de experimentos (o código já a exige ao ser publicado, mesmo sem a 0061) | remover gatilhos, funções e colunas; recriar `count_material_visit` |
| 0062 | escrita no Google, tipo de referência, espelho de campanhas | nada é escrito no Google; referência vale como estimada; sem espelho | — | apagar tabelas, conexões de escrita e coluna |
| 0063 | margem por produto/vigência, revisão de mídia, pós-execução | regras da 0056; sem revisão de mídia nem pós-execução | **imagens e vídeos já aprovados ou agendados ficam bloqueados até uma pessoa revisar cada um**; regra de margem nova pode barrar aceite | recriar `private.policy_blocks` da 0056, remover colunas e tabelas |

Ordem: backup verificado → restaurar em projeto isolado → aplicar em ordem no staging → conferir RLS e login → só então produção. Reverter código = voltar o deploy; não apagar dados para desfazer migração.
