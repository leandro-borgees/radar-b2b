-- R3-16: depoimento usável no site, com consentimento explícito e revogável. Aditiva.
-- A página guarda só o id; o texto é lido na hora, então revogar tira do ar sem republicar.
-- Sem ela o aplicativo segue como antes: não há depoimentos no site.
-- Reversão: drop table public.feedback_testimonials;
create table public.feedback_testimonials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  feedback_id uuid not null,
  -- Trecho literal do que o cliente escreveu (conferido no servidor).
  quote text not null check (length(quote) between 1 and 4000),
  display_name text not null default '' check (length(display_name) <= 400),
  consent_note text not null check (length(consent_note) between 1 and 4000),
  authorized_by uuid,
  authorized_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (workspace_id, id),
  foreign key (workspace_id, feedback_id) references public.feedback_items(workspace_id, id) on delete cascade
);
create unique index on public.feedback_testimonials (workspace_id, feedback_id) where revoked_at is null;

-- Contém dado pessoal: mídia não lê; a gravação é só do servidor.
select private.apply_rls('feedback_testimonials', '{owner,commercial_manager,sales}', null);
