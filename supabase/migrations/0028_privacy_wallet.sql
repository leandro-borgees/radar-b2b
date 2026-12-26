-- 0028: bloqueio da carteira protegida configurável por operação. Aditiva; desligado por padrão (como na 0008).
-- Reversão: restaurar a função da 0008 e "drop table public.wallet_settings".

create table public.wallet_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  block_enabled boolean not null default false,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

-- Só o proprietário liga ou desliga.
select private.apply_rls('wallet_settings', '{owner,commercial_manager,sales}', '{owner}');
drop policy wallet_settings_delete on public.wallet_settings;
create trigger audit_wallet_settings after insert or update on public.wallet_settings
  for each row execute function private.audit();

-- Sem linha = desligado. Ligado, vale a regra da 0002 (com exceções vigentes).
create or replace function public.is_company_protected(ws uuid, company uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is not null and not private.is_member(ws) then null else
    exists (select 1 from public.wallet_settings s where s.workspace_id = ws and s.block_enabled)
    and exists (select 1 from public.companies c
      join public.protected_accounts p on p.workspace_id = c.workspace_id and p.active
      where c.workspace_id = ws and c.id = company and (
        (p.document is not null and p.document = c.document)
        or (p.domain is not null and lower(p.domain) = lower(c.domain))
        or exists (select 1 from unnest(p.aliases || p.company_name) a, unnest(c.aliases || c.name) b
                   where lower(a) = lower(b))))
    and not exists (select 1 from public.protection_exceptions e
      where e.workspace_id = ws and e.company_id = company and e.expires_at > now())
  end
$$;
