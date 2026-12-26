-- R3-04 agência de marketing interna e R3-16 reputação e feedback. Somente aditiva.
-- Sem ela o estúdio segue como antes; marca, calendário editorial, agendamento e feedback ficam indisponíveis.
-- Reversão: drop table public.feedback_replies, public.feedback_items, public.piece_publications,
--           public.editorial_items, public.brand_profiles;
-- Só o servidor grava (as telas conferem o papel).

create table public.brand_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  logo_url text check (logo_url ~* '^https://'),
  rights_note text,
  colors text[] not null default '{}',
  voice text,
  audience text,
  differentials text,
  restrictions text[] not null default '{}',
  channel_tones jsonb not null default '{}',
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id)
);

create table public.editorial_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  theme text not null check (length(theme) between 3 and 160),
  objective text not null check (objective in ('awareness','capture','conversion','repurchase')),
  segment text,
  channel text not null,
  product_id uuid,
  calendar_event_id uuid,
  owner_id uuid,
  brief_id uuid,
  status text not null default 'planned' check (status in ('planned','briefed','cancelled')),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete set null (product_id),
  foreign key (workspace_id, calendar_event_id) references public.calendar_events(workspace_id, id) on delete set null (calendar_event_id),
  foreign key (workspace_id, brief_id) references public.creative_briefs(workspace_id, id) on delete set null (brief_id)
);
create index on public.editorial_items (workspace_id, day);

-- Publicação manual assistida: não há publicação por API. "published" é o que uma pessoa informou.
create table public.piece_publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  asset_id uuid not null,
  channel text not null,
  scheduled_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','published','cancelled')),
  code text not null,
  tracked_url text,
  published_url text,
  published_at timestamptz,
  published_by uuid,
  cancel_reason text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, code),
  check (status <> 'published' or (published_at is not null and published_by is not null)),
  foreign key (workspace_id, asset_id) references public.creative_assets(workspace_id, id) on delete cascade
);
create index on public.piece_publications (workspace_id, scheduled_at);
create unique index on public.piece_publications (workspace_id, asset_id, channel) where status = 'scheduled';

create table public.feedback_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source text not null check (source in ('own_survey','google_business','social_own','whatsapp','email','phone','site','in_person')),
  entry text not null check (entry in ('manual','csv')),
  external_ref text,
  -- Fica depois de anonimizar: reimportar o mesmo arquivo não devolve o dado pessoal.
  dedupe_key text not null,
  received_on date not null,
  rating smallint check (rating between 1 and 5),
  author_label text,
  body text not null,
  contact_id uuid,
  opportunity_id uuid,
  product_id uuid,
  -- Inferências (por regras ou corrigidas por uma pessoa).
  category text not null,
  sentiment text not null check (sentiment in ('positive','neutral','negative','mixed')),
  urgency text not null check (urgency in ('low','medium','high')),
  confidence text not null check (confidence in ('low','medium','high')),
  classified_by text not null default 'rules' check (classified_by in ('rules','human')),
  status text not null default 'new' check (status in ('new','in_progress','resolved','removed')),
  task_id uuid references public.tasks(id) on delete set null,
  assignee_id uuid,
  due_at timestamptz,
  resolution_note text,
  lesson text,
  resolved_at timestamptz,
  testimonial_consent_note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete set null (contact_id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete set null (opportunity_id),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete set null (product_id)
);
create index on public.feedback_items (workspace_id, received_on desc);

create table public.feedback_replies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  feedback_id uuid not null,
  body text not null,
  status text not null default 'draft' check (status in ('draft','approved','published','discarded')),
  -- A aprovação vale só para este texto.
  approved_hash text,
  approved_by uuid,
  approved_at timestamptz,
  published_url text,
  published_by uuid,
  published_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check (status not in ('approved','published') or (approved_hash is not null and approved_by is not null)),
  foreign key (workspace_id, feedback_id) references public.feedback_items(workspace_id, id) on delete cascade
);

select private.apply_rls('brand_profiles', '{owner,commercial_manager,media,sales}', null);
select private.apply_rls('editorial_items', '{owner,commercial_manager,media,sales}', null);
select private.apply_rls('piece_publications', '{owner,commercial_manager,media,sales}', null);
-- Contêm dado pessoal: mídia não lê.
select private.apply_rls('feedback_items', '{owner,commercial_manager,sales}', null);
select private.apply_rls('feedback_replies', '{owner,commercial_manager,sales}', null);
