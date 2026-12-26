-- R3-10 liga uma reunião registrada ao evento da agenda que a originou. Aditiva.
-- Sem ela o aplicativo segue como antes: só o vínculo evento ↔ reunião fica indisponível.
-- Reversão: alter table public.meetings drop column connector_item_id;

alter table public.meetings add column connector_item_id uuid;
alter table public.meetings add constraint meetings_connector_item_fk
  foreign key (workspace_id, connector_item_id) references public.connector_items(workspace_id, id)
  on delete set null (connector_item_id);
create index on public.meetings (workspace_id, connector_item_id) where connector_item_id is not null;
