-- Pedido ao diretor (opcional; o código funciona sem). Uma automação por tipo em cada operação.
create unique index if not exists automations_workspace_kind_key on public.automations (workspace_id, kind);
