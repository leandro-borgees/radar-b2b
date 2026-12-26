-- R38-04 publicação oficial (Facebook/Instagram) e R38-16 avaliações do Perfil da Empresa no Google. Aditiva.
-- Sem ela o aplicativo segue como antes: publicação e resposta continuam manuais.
-- Reversão: drop table public.social_deliveries; apagar conexões meta_social/google_business e restaurar os três checks.

alter table public.connections drop constraint connections_provider_check;
alter table public.connections add constraint connections_provider_check check (provider in
  ('google_ads','instagram_ads','whatsapp','google_gmail','google_drive','google_calendar','meta_social','google_business'));

alter table public.connector_resources drop constraint connector_resources_kind_check;
alter table public.connector_resources add constraint connector_resources_kind_check
  check (kind in ('label','folder','file','calendar','location'));

alter table public.feedback_items drop constraint feedback_items_entry_check;
alter table public.feedback_items add constraint feedback_items_entry_check check (entry in ('manual','csv','api'));

-- Autorização fixada e estado da entrega por API: uma publicação OU uma resposta. Sem texto nem token.
create table public.social_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  publication_id uuid,
  reply_id uuid,
  connection_id uuid not null,
  -- Página, conta do Instagram ou avaliação aprovada: trocar o destino invalida a autorização.
  target_id text not null,
  payload_hash text not null,
  text_asset_id uuid,
  image_asset_id uuid,
  state text not null default 'approved' check (state in
    ('approved','sending','uncertain','pending_review','rejected','published','failed','revoked')),
  approved_by uuid not null,
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  container_id text,
  remote_id text,
  remote_url text,
  attempted_at timestamptz,
  error text,
  unique (workspace_id, id),
  check ((publication_id is null) <> (reply_id is null)),
  check (state <> 'published' or remote_id is not null),
  foreign key (workspace_id, publication_id) references public.piece_publications(workspace_id, id) on delete cascade,
  foreign key (workspace_id, reply_id) references public.feedback_replies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade
);
-- Uma entrega viva por publicação ou resposta: é o que impede a postagem em duplicidade.
create unique index on public.social_deliveries (publication_id)
  where state in ('approved','sending','uncertain','published');
create unique index on public.social_deliveries (reply_id)
  where state in ('approved','sending','uncertain','pending_review','published');

-- Só o servidor grava.
-- Respostas a avaliações ficam fora do alcance de `media`, como o próprio feedback (0040).
alter table public.social_deliveries enable row level security;
create policy social_deliveries_read on public.social_deliveries for select to authenticated using (
  private.has_role(workspace_id, '{owner,commercial_manager,sales}'::public.member_role[])
  or (publication_id is not null and private.has_role(workspace_id, '{media}'::public.member_role[])));
