-- Frente G (estúdio): somente índices para a biblioteca. O código funciona sem isto.
create index if not exists creative_assets_library on public.creative_assets (workspace_id, created_at desc);
create index if not exists creative_assets_brief on public.creative_assets (workspace_id, brief_id);
