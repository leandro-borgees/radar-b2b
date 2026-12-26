-- R3-05: etapa de aprovação antes de publicar uma versão de página. Só acrescenta; sem ela o app publica como antes.
-- Reversão: drop trigger landing_pages_approval on public.landing_pages; drop trigger landing_experiments_approval
--           on public.landing_experiments; drop function private.require_landing_approval(); drop table public.landing_approvals;
-- A versão é imutável: a aprovação vale para aquele conteúdo exato. Sem dado de titular (só o usuário que aprovou).
create table public.landing_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  page_id uuid not null,
  version_id uuid not null,
  approved_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, version_id),
  foreign key (workspace_id, page_id, version_id) references public.landing_page_versions(workspace_id, page_id, id) on delete cascade
);
select private.apply_rls('landing_approvals', '{owner,commercial_manager,sales,media}', null);
create policy landing_approvals_insert on public.landing_approvals for insert to authenticated
  with check (private.has_role(workspace_id, '{owner,commercial_manager}') and approved_by = (select auth.uid()));

-- O que já foi publicado continua podendo voltar ao ar.
insert into public.landing_approvals (workspace_id, page_id, version_id, approved_by, created_at)
select distinct on (p.workspace_id, p.version_id) p.workspace_id, p.page_id, p.version_id, p.actor_id, p.created_at
from public.landing_publications p
join public.landing_page_versions v on v.workspace_id = p.workspace_id and v.page_id = p.page_id and v.id = p.version_id
where p.action = 'publish'
order by p.workspace_id, p.version_id, p.created_at;

-- Vale para publicar, reverter, mudar o que está no ar e para a variante B do teste, mesmo por chamada direta à API.
create function private.require_landing_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.landing_page_versions;
begin
  if tg_table_name = 'landing_experiments' then
    if not exists (select 1 from public.landing_approvals where workspace_id = new.workspace_id and version_id = new.version_b) then
      raise exception 'Esta versão ainda não foi aprovada.';
    end if;
    return new;
  end if;
  if not new.published then return new; end if;
  -- Nada muda no que o público vê (a categoria pode ficar vazia quando é excluída do catálogo).
  if tg_op = 'UPDATE' and old.published and old.published_version_id is not distinct from new.published_version_id
    and old.title is not distinct from new.title and old.body is not distinct from new.body and old.extras is not distinct from new.extras
    and (new.category_id is null or old.category_id is not distinct from new.category_id) then return new; end if;
  if new.published_version_id is null then
    if auth.uid() is not null then raise exception 'Publique uma versão aprovada.'; end if;
    return new;
  end if;
  if not exists (select 1 from public.landing_approvals where workspace_id = new.workspace_id and version_id = new.published_version_id) then
    raise exception 'Esta versão ainda não foi aprovada.';
  end if;
  -- Pela API, o que vai ao ar é exatamente o conteúdo aprovado.
  if auth.uid() is not null then
    select * into v from public.landing_page_versions where workspace_id = new.workspace_id and id = new.published_version_id;
    if new.extras is distinct from v.content or new.title is distinct from v.content->>'title' or new.body is distinct from v.content->>'body'
      or new.category_id is distinct from nullif(v.content->>'category_id', '')::uuid then
      raise exception 'O conteúdo no ar precisa ser o da versão aprovada.';
    end if;
  end if;
  return new;
end $$;
create trigger landing_pages_approval before insert or update of published, published_version_id, title, body, category_id, extras
  on public.landing_pages for each row execute function private.require_landing_approval();
create trigger landing_experiments_approval before insert or update of version_b on public.landing_experiments
  for each row execute function private.require_landing_approval();
