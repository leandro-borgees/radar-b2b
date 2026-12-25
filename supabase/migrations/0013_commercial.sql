-- 0013: lead score, cadências, abordagens, base de conhecimento e qualificação. Somente aditiva.

alter table public.opportunities
  add column score smallint check (score between 0 and 100),
  add column score_class text check (score_class in ('A','B','C')),
  add column score_coverage smallint check (score_coverage between 0 and 100),
  add column score_detail jsonb,
  add column scored_at timestamptz,
  add column manual_priority smallint check (manual_priority between 1 and 3),
  add column priority_reason text,
  add column inbound_at timestamptz,
  add column first_response_at timestamptz,
  add column estimated_value_cents bigint check (estimated_value_cents >= 0),
  add column quantity int check (quantity > 0),
  add column occasion text,
  add column lead_source text,
  add constraint manual_priority_reason check (manual_priority is null or length(coalesce(priority_reason, '')) >= 5);
create index on public.opportunities (workspace_id, score desc nulls last);

alter table public.tasks add column kind text not null default 'follow_up',
  add column dedupe_key text;
create unique index on public.tasks (workspace_id, dedupe_key) where dedupe_key is not null;

create table public.cadences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  purpose text not null check (purpose in ('prospecting','inbound','proposal','repurchase','partner')),
  -- [{"day":0,"channel":"email","title":"...","template":"..."}]
  steps jsonb not null default '[]' check (jsonb_typeof(steps) = 'array'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name)
);
create table public.cadence_enrollments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  cadence_id uuid not null,
  opportunity_id uuid not null,
  contact_id uuid,
  step int not null default 0,
  status text not null default 'active' check (status in ('active','paused','stopped','done')),
  stop_reason text,
  next_at timestamptz,
  started_at timestamptz not null default now(),
  dedupe_key text not null,
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, cadence_id) references public.cadences(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade
);
create index on public.cadence_enrollments (workspace_id, status, next_at);

create table public.outreach_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  enrollment_id uuid,
  opportunity_id uuid not null,
  contact_id uuid,
  channel text not null check (channel in ('email','call','whatsapp','linkedin','visit','other')),
  direction text not null default 'out' check (direction in ('out','in')),
  subject text,
  body text not null,
  context jsonb not null default '{}',
  -- 'done_manual': o operador fez pelo próprio canal. 'sent'/'simulated' só o servidor grava.
  status text not null default 'draft' check (status in
    ('draft','done_manual','sent','simulated','blocked','failed','replied','bounced','discarded')),
  result text,
  block_reason text,
  idempotency_key text,
  actor_id uuid default auth.uid(),
  occurred_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, enrollment_id) references public.cadence_enrollments(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade
);
create index on public.outreach_messages (workspace_id, opportunity_id, created_at desc);
create function private.guard_outreach() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and new.status in ('sent','simulated')
     and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    raise exception 'Envio é registrado pelo servidor';
  end if;
  return new;
end $$;
create trigger guard_outreach before insert or update on public.outreach_messages
  for each row execute function private.guard_outreach();

create table public.knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  topic text not null,
  question text,
  answer text not null check (length(answer) between 3 and 4000),
  -- 'internal' nunca vai para o comprador.
  audience text not null default 'internal' check (audience in ('public','internal')),
  source text not null,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table public.lead_qualifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  data jsonb not null default '{}',
  missing text[] not null default '{}',
  summary text,
  suggested_reply text,
  needs_human boolean not null default false,
  handoff_reason text,
  simulated boolean not null default false,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, opportunity_id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

select private.apply_rls('cadences', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('cadence_enrollments', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy cadence_enrollments_delete on public.cadence_enrollments;
select private.apply_rls('outreach_messages', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy outreach_messages_delete on public.outreach_messages;
select private.apply_rls('knowledge_entries', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('lead_qualifications', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
