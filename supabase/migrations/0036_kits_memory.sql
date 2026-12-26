-- R3-08 recomendações de kit e R3-09 memória comercial da empresa. Aditiva.
-- Sem ela o aplicativo segue como antes: configurador e cotação funcionam; salvar recomendação e memória ficam indisponíveis.
-- Reversão: drop table public.kit_recommendations, public.company_memory, public.company_memory_settings;
--           drop function private.guard_memory_authorship().

create table public.kit_recommendations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  company_id uuid,
  contact_id uuid,
  -- Pedido (finalidade, público, orçamento...) e fotografia da opção escolhida com a evidência do catálogo.
  brief jsonb not null default '{}',
  snapshot jsonb not null default '{}',
  total_cents bigint not null check (total_cents >= 0),
  quote_id uuid,
  quote_version_id uuid,
  converting_at timestamptz,
  dedupe_key text not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade
);

create table public.company_memory (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid not null,
  contact_id uuid,
  kind text not null check (kind in ('fact','preference','inference','objection')),
  -- A aplicação limita a 80 e 500; a folga aqui evita que a anonimização (que troca o nome) falhe.
  key text not null check (length(key) between 1 and 400),
  value text not null check (length(value) between 1 and 4000),
  source_type text not null check (source_type in ('manual','conversation','order','quote','event','signal','document')),
  source_id text,
  source_url text check (source_url ~* '^(https?://|/)'),
  event_date date,
  confidence text not null default 'medium' check (confidence in ('low','medium','high')),
  sensitivity text not null default 'normal' check (sensitivity in ('normal','restricted')),
  author_id uuid default auth.uid(),
  skill text,
  status text not null default 'current' check (status in ('current','outdated','contested')),
  superseded_by uuid,
  expires_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade
);
create index on public.company_memory (workspace_id, company_id, status);

-- company_id nulo = a operação inteira.
create table public.company_memory_settings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid,
  disabled boolean not null default false,
  updated_at timestamptz not null default now(),
  unique nulls not distinct (workspace_id, company_id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);

-- O autor é sempre quem gravou, nunca um valor enviado pela API.
create function private.guard_memory_authorship() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then new.author_id := auth.uid(); else new.author_id := old.author_id; end if;
  return new;
end $$;
create trigger guard_memory_authorship before insert or update on public.company_memory
  for each row execute function private.guard_memory_authorship();

select private.apply_rls('kit_recommendations', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy kit_recommendations_delete on public.kit_recommendations;
select private.apply_rls('company_memory_settings', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('company_memory', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
-- Informação restrita é só da gestão; excluir também.
drop policy company_memory_read on public.company_memory;
create policy company_memory_read on public.company_memory for select to authenticated using (
  private.has_role(workspace_id, '{owner,commercial_manager}')
  or (sensitivity = 'normal' and private.has_role(workspace_id, '{sales}')));
drop policy company_memory_delete on public.company_memory;
create policy company_memory_delete on public.company_memory for delete to authenticated
  using (private.has_role(workspace_id, '{owner,commercial_manager}'));
