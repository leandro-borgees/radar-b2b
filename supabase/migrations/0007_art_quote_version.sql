-- 0007: a aprovação de arte fica ligada à versão do orçamento.
-- A ligação é feita pelo banco quando o link de aprovação é gerado, sempre com a versão publicada
-- mais recente (itens imutáveis). A ordem só sai se os itens dessa versão forem os da versão aprovada.

alter table public.art_versions add column quote_version_id uuid;
alter table public.art_versions add constraint art_quote_version_fk
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade;

-- Dados existentes (antes do gatilho abaixo, que impediria a atualização).
-- Arte já decidida ou sem link: versão vigente quando o arquivo foi enviado; se ainda não havia, a primeira publicada.
update public.art_versions a set quote_version_id = coalesce(
  (select v.id from public.quote_versions v where v.quote_id = a.quote_id and v.published_at <= a.created_at
    order by v.version desc limit 1),
  (select v.id from public.quote_versions v where v.quote_id = a.quote_id and v.published_at is not null
    order by v.version limit 1));
-- Arte pendente com link em aberto: o cliente decide agora, sobre a versão atual.
update public.art_versions a set quote_version_id =
  (select v.id from public.quote_versions v where v.quote_id = a.quote_id and v.status <> 'draft'
    order by v.version desc limit 1)
  where a.status = 'pending' and a.token_hash is not null;

create function private.bind_art_version() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- O valor informado por quem grava nunca é aceito.
  if tg_op = 'INSERT' then new.quote_version_id := null;
  else new.quote_version_id := old.quote_version_id;
  end if;
  if new.status = 'pending' and new.token_hash is not null
     and (tg_op = 'INSERT' or new.token_hash is distinct from old.token_hash) then
    select v.id into new.quote_version_id from public.quote_versions v
      where v.workspace_id = new.workspace_id and v.quote_id = new.quote_id and v.status <> 'draft'
      order by v.version desc limit 1;
  end if;
  return new;
end $$;
create trigger bind_art_version before insert or update on public.art_versions
  for each row execute function private.bind_art_version();

-- O que a arte representa. Espelhado em src/modules/sales/art.ts.
create function private.art_spec(items jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(s order by s::text), '[]'::jsonb) from (
    select jsonb_build_array(coalesce(e->>'description', ''), coalesce(e->>'variant', ''),
      coalesce(e->>'engraving', ''), e->'quantity') as s
    from jsonb_array_elements(items) e) t
$$;

create or replace function private.check_production_order() returns trigger language plpgsql security definer set search_path = '' as $$
declare approved public.quote_versions; art public.art_versions;
begin
  select v.* into approved from public.quote_versions v where v.id = new.quote_version_id and v.status = 'approved';
  select a.* into art from public.art_versions a where a.id = new.art_version_id and a.status = 'approved';
  if approved.id is null or art.id is null or art.quote_id <> approved.quote_id then
    raise exception 'A ordem exige proposta e arte aprovadas na versão vigente';
  end if;
  if not exists (select 1 from public.quote_versions b where b.id = art.quote_version_id and b.quote_id = approved.quote_id
      and private.art_spec(b.items) = private.art_spec(approved.items)) then
    raise exception 'A arte aprovada é de itens diferentes dos da proposta. Envie a arte novamente e peça nova aprovação.';
  end if;
  return new;
end $$;
