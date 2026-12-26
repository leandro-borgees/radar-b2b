-- R3-13: o piso de margem do produto segue o id gravado no item, não o texto digitado.
-- Aditiva e idempotente. Sem ela o banco segue comparando pelo nome (0031).
-- Reversão: recriar private.needs_exception da 0031, remover o gatilho remember_quote_products e a tabela quote_product_links.

-- Memória dos produtos já citados em cada orçamento. Só o gatilho escreve: apagar o vínculo do item não apaga o piso.
create table if not exists public.quote_product_links (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_id uuid not null,
  product_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (quote_id, product_id),
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade,
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade
);
alter table public.quote_product_links enable row level security;
drop policy if exists quote_product_links_read on public.quote_product_links;
create policy quote_product_links_read on public.quote_product_links for select to authenticated
  using (private.has_role(workspace_id, '{owner,commercial_manager,sales,finance}'::public.member_role[]));

create or replace function private.remember_quote_products() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.quote_product_links (workspace_id, quote_id, product_id)
    select distinct new.workspace_id, new.quote_id, p.id
    from jsonb_array_elements(case when jsonb_typeof(new.items) = 'array' then new.items else '[]'::jsonb end) i
    join public.products p on p.workspace_id = new.workspace_id
      and (p.id::text = lower(i->>'product_id') or lower(btrim(p.name)) = lower(btrim(i->>'description')))
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists remember_quote_products on public.quote_versions;
create trigger remember_quote_products after insert or update of items, quote_id on public.quote_versions
  for each row execute function private.remember_quote_products();

-- Orçamentos que já existem: o que hoje casa pelo nome passa a ser lembrado.
insert into public.quote_product_links (workspace_id, quote_id, product_id)
  select distinct v.workspace_id, v.quote_id, p.id
  from public.quote_versions v
  cross join lateral jsonb_array_elements(case when jsonb_typeof(v.items) = 'array' then v.items else '[]'::jsonb end) i
  join public.products p on p.workspace_id = v.workspace_id
    and (p.id::text = lower(i->>'product_id') or lower(btrim(p.name)) = lower(btrim(i->>'description')))
on conflict do nothing;

-- Piso por produto: o id do item; o nome (itens antigos; só aumenta o piso); e tudo que o orçamento já citou,
-- salvo quando todo item tem vínculo E o texto igual ao nome do produto (troca de fato no catálogo).
create or replace function private.needs_exception(p_ws uuid, p_version uuid, p_items jsonb, p_total bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  with item as (
    select lower(i->>'product_id') as product_id, lower(btrim(i->>'description')) as name
    from jsonb_array_elements(case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end) i
  )
  select coalesce((
    select coalesce(cardinality(c.pending_costs), 0) > 0 or p_total = 0
      or (p_total - (c.supply_cents + c.engraving_cents + c.other_direct_cents + c.packaging_cents + c.freight_cost_cents)) * 10000
         < p_total * greatest(
             coalesce((select (w.commercial_rules->>'min_margin_bps')::int from public.workspaces w where w.id = p_ws), 0),
             coalesce(c.min_margin_bps, 0), coalesce(c.floor_bps, 0),
             coalesce((select max(pc.min_margin_bps) from public.product_commercials pc
               join public.products p on p.id = pc.product_id and p.workspace_id = pc.workspace_id
               where pc.workspace_id = p_ws and (
                 p.id::text in (select product_id from item)
                 or lower(btrim(p.name)) in (select name from item)
                 or (exists (select 1 from item where not exists (
                       select 1 from public.products x where x.workspace_id = p_ws and x.id::text = item.product_id
                         and lower(btrim(x.name)) = item.name))
                     and p.id in (select l.product_id from public.quote_product_links l
                       join public.quote_versions v on v.quote_id = l.quote_id and v.workspace_id = l.workspace_id
                       where v.id = p_version and v.workspace_id = p_ws)))), 0))
    from public.quote_version_costs c where c.quote_version_id = p_version and c.workspace_id = p_ws
  ), true)
$$;
