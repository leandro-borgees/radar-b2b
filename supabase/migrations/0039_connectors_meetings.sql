-- R3-10 conectores Google (Gmail, Drive, Agenda) e R3-11 reuniões. Aditiva.
-- Sem ela o aplicativo segue como antes: as telas novas avisam que a migração falta.
-- Reversão: drop table public.meetings, public.connector_items, public.connector_resources;
--           apagar conexões google_gmail/google_drive/google_calendar e restaurar o check de provider.

alter table public.connections drop constraint connections_provider_check;
alter table public.connections add constraint connections_provider_check check (provider in
  ('google_ads','instagram_ads','whatsapp','google_gmail','google_drive','google_calendar'));

-- Só o que o proprietário escolheu (rótulo, pasta, arquivo ou agenda) é sincronizado.
create table public.connector_resources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  kind text not null check (kind in ('label','folder','file','calendar')),
  external_id text not null,
  name text not null,
  cursor jsonb not null default '{}',
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (connection_id, external_id),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade
);

-- Metadados mínimos do que foi lido. O conteúdo vem de terceiros: é dado, nunca instrução.
create table public.connector_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  resource_id uuid not null,
  kind text not null check (kind in ('message','file','event')),
  external_id text not null,
  version text,
  title text not null,
  occurred_at timestamptz,
  data jsonb not null default '{}',
  emails text not null default '',
  company_id uuid,
  contact_id uuid,
  opportunity_id uuid,
  removed_at timestamptz,
  -- Anonimizado a pedido: fica só o identificador, para a próxima sincronização não trazer de volta.
  erased_at timestamptz,
  synced_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (connection_id, external_id),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade,
  foreign key (workspace_id, resource_id) references public.connector_resources(workspace_id, id) on delete cascade,
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create index on public.connector_items (workspace_id, occurred_at desc);

create table public.meetings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null,
  held_on date,
  company_id uuid,
  contact_id uuid,
  opportunity_id uuid,
  -- Sem registro de autorização não há reunião.
  consent_basis text not null check (consent_basis in ('participants_consent','transcript_provided','own_notes')),
  consent_note text,
  consent_confirmed boolean not null check (consent_confirmed),
  consent_by uuid,
  purpose text not null,
  participants text,
  retention_until date not null,
  source text not null check (source in ('audio','transcript','notes')),
  -- null = ainda sem texto; 'provider' só quando um provedor transcreveu de fato.
  transcript_origin text check (transcript_origin in ('imported','provider','notes')),
  audio_path text,
  audio_mime text,
  audio_size bigint,
  status text not null default 'awaiting_transcript' check (status in
    ('awaiting_transcript','transcribing','transcribed','extracted','applied','revoked')),
  segments jsonb not null default '[]',
  search_text text not null default '',
  content_hash text,
  facts jsonb not null default '[]',
  facts_source text check (facts_source in ('ai','rules')),
  error text,
  quote_id uuid,
  quote_claimed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, content_hash),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade
);
create index on public.meetings (workspace_id, created_at desc);

-- Escrita só pelo servidor (papel conferido na ação); leitura por papel.
select private.apply_rls('connector_resources', '{owner,commercial_manager}', null);
select private.apply_rls('connector_items', '{owner,commercial_manager}', null);
select private.apply_rls('meetings', '{owner,commercial_manager,sales}', null);

update storage.buckets set allowed_mime_types = allowed_mime_types
  || array['audio/mpeg','audio/wav','audio/mp4','audio/ogg','audio/webm','audio/x-m4a','audio/x-wav']
  where id = 'private-files' and not ('audio/mpeg' = any(allowed_mime_types));
