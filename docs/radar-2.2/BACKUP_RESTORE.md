# Backup, restauração e rollback — PROCEDIMENTO PROPOSTO, NÃO TESTADO

Nenhum backup foi verificado e nenhuma restauração foi feita. O plano do Supabase e o que ele inclui não foram conferidos.

## Objetivos propostos (dono aprova)
RPO 24 h (um backup por dia); RTO 8 h. Só passam a valer depois de um ensaio. Responsável: dono.

## Backup
1. Supabase > Database > Backups: anotar plano, frequência e retenção.
2. Cópia lógica fora do provedor: `supabase db dump` (schema, `--data-only` e `--role-only`) em local cifrado e fora do Git. O dump tem dados pessoais. Conferir se Auth está incluído.
3. Storage não vai no dump: copiar os buckets `catalog` e `private-files`.
4. Guardar `APP_ENCRYPTION_KEY` em cofre separado: sem ela os tokens salvos são ilegíveis.

## Restauração (sempre em projeto isolado primeiro)
1. Projeto novo; travas `ALLOW_LIVE_*=false`; sem cron apontando para ele.
2. Restaurar papéis, schema e dados; subir os arquivos.
3. Conferir: contagem por tabela, RLS e políticas, gatilhos, login, download assinado, migrações até 0021.
4. Cancelar jobs pendentes antes de ligar qualquer worker.
5. Refazer anonimizações e expurgos posteriores à data do backup (ver auditoria).
6. Registrar duração (RTO medido) e idade dos dados (RPO medido).

## Rollback
- Código: voltar ao deploy anterior na Vercel. O 2.2 não cria tabela; `0025` só acrescenta um MIME e o código anterior a ignora.
- Dados gravados pelo 2.2 (`radar_settings.channels`, `agent_memory`, `webhook_events`) podem ficar.
- Não há migrações de desfazer; não remover migração aplicada apagando dados.

## Antes de qualquer migração em produção
Backup do dia verificado, ensaio em staging e autorização do dono.
