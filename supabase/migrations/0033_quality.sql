-- R3-15: achados do fiscal de qualidade e quarentena. Somente aditiva.
-- Sem ela os controles determinísticos continuam valendo; só não há painel nem liberação.
-- Nunca guarda o texto da mensagem: só o identificador, o hash e o trecho já redigido.
create table public.quality_findings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (channel in ('whatsapp','email','webchat')),
  origin text not null check (origin in ('human','automated')),
  subject_id text not null,
  content_hash text not null,
  result text not null check (result in ('APROVADO','CORRIGIR','REVISAO_HUMANA','BLOQUEADO')),
  severity text not null check (severity in ('hard','soft')),
  findings jsonb not null default '[]',
  status text not null check (status in ('open','warned','released','dismissed')),
  attempts int not null default 1 check (attempts > 0),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, channel, subject_id, content_hash)
);
create index on public.quality_findings (workspace_id, created_at desc);
-- Só o servidor grava: a liberação passa pela ação que confere o papel de proprietário.
select private.apply_rls('quality_findings', '{owner,commercial_manager}', null);
