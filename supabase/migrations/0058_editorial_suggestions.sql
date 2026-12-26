-- R3-04: sugestões do diretor no calendário editorial e referências visuais da marca. Somente aditiva.
-- Sem ela o diretor não grava sugestões e o perfil de marca segue sem o campo de referências.
-- Reversão: apagar itens 'suggested'; remover as colunas source_key e visual_references; restaurar o check antigo.

alter table public.editorial_items add column source_key text;
-- Uma sugestão por necessidade: cancelada continua ocupando a chave e não volta.
alter table public.editorial_items add constraint editorial_items_source_key unique (workspace_id, source_key);
alter table public.editorial_items drop constraint editorial_items_status_check;
alter table public.editorial_items add constraint editorial_items_status_check
  check (status in ('suggested','planned','briefed','cancelled'));

alter table public.brand_profiles add column visual_references text;
