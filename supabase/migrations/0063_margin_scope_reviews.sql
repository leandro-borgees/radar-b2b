-- R38-13: regra de margem por produto e com vigência.
-- Precedência: todas as regras vigentes que se aplicam valem juntas; manda a maior margem mínima e a alçada mais
-- estrita, somadas ao piso geral e ao do produto (nenhuma regra afrouxa outra).
-- Aditiva. Sem ela o aplicativo segue com as regras da 0056.
-- Reversão: recriar private.policy_blocks da 0056, apagar product_id, valid_from e valid_until e recriar a checagem.

alter table public.margin_policies
  add column if not exists product_id uuid,
  add column if not exists valid_from date,
  add column if not exists valid_until date;

do $$
declare c text;
begin
  for c in select conname from pg_constraint
    where conrelid = 'public.margin_policies'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%coalesce%'
  loop execute format('alter table public.margin_policies drop constraint %I', c); end loop;
end $$;
alter table public.margin_policies
  drop constraint if exists margin_policies_criteria,
  drop constraint if exists margin_policies_validity,
  drop constraint if exists margin_policies_product,
  add constraint margin_policies_criteria check (coalesce(segment, campaign, min_quantity::text, max_quantity::text, product_id::text) is not null),
  add constraint margin_policies_validity check (valid_until is null or valid_from is null or valid_until >= valid_from),
  add constraint margin_policies_product foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade;

-- Mesma regra de src/modules/sales/margin-policy.ts. Regra de produto: itens pelo vínculo ou pelo nome; sem nenhum,
-- os itens sem vínculo fiel quando o orçamento já citou o produto (0041). A quantidade é a soma desses itens.
create or replace function private.policy_blocks(p_ws uuid, p_quote uuid, p_version uuid, p_items jsonb, p_total bigint, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with deal as (
    select lower(btrim(c.segment)) as segment,
      lower(btrim(coalesce(nullif(o.attributed_origin->>'utm_campaign', ''), o.attributed_origin->>'campaign_id'))) as campaign,
      (now() at time zone w.timezone)::date as today
    from public.quotes q
    join public.workspaces w on w.id = q.workspace_id
    join public.opportunities o on o.id = q.opportunity_id and o.workspace_id = q.workspace_id
    left join public.companies c on c.id = o.company_id and c.workspace_id = o.workspace_id
    where q.id = p_quote and q.workspace_id = p_ws
  ), item as (
    select lower(i->>'product_id') as product_id, lower(btrim(i->>'description')) as name, (i->>'quantity')::numeric as quantity
    from jsonb_array_elements(case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end) i
  )
  select exists (
    select 1 from public.margin_policies p
    cross join deal
    join public.quote_version_costs k on k.quote_version_id = p_version and k.workspace_id = p_ws
    cross join lateral (
      select case when p.product_id is null then (select max(i.quantity) from item i)
        else coalesce(
          (select sum(coalesce(i.quantity, 0)) from item i join public.products x on x.id = p.product_id and x.workspace_id = p_ws
             where i.product_id = x.id::text or i.name = lower(btrim(x.name))),
          (select sum(coalesce(i.quantity, 0)) from item i
             where exists (select 1 from public.quote_product_links l
                 where l.workspace_id = p_ws and l.quote_id = p_quote and l.product_id = p.product_id)
               and not exists (select 1 from public.products x
                 where x.workspace_id = p_ws and x.id::text = i.product_id and lower(btrim(x.name)) = i.name)))
      end as n
    ) qty
    where p.workspace_id = p_ws and p.active
      and (p.valid_from is null or p.valid_from <= deal.today)
      and (p.valid_until is null or p.valid_until >= deal.today)
      and (p.product_id is null or qty.n is not null)
      and (p.segment is null or lower(btrim(p.segment)) = deal.segment)
      and (p.campaign is null or lower(btrim(p.campaign)) = deal.campaign)
      and (p.min_quantity is null or coalesce(qty.n, 0) >= p.min_quantity)
      and (p.max_quantity is null or coalesce(qty.n, 0) <= p.max_quantity)
      and (p_total - (k.supply_cents + k.engraving_cents + k.other_direct_cents + k.packaging_cents + k.freight_cost_cents)) * 10000
          < p_total * p.min_margin_bps
      and not exists (select 1 from public.memberships m
        where m.workspace_id = p_ws and m.user_id = p_user and m.revoked_at is null
          and (m.role = 'owner' or (p.approver = 'commercial_manager' and m.role = 'commercial_manager')))
  )
$$;

-- R38-15: revisão humana de imagem e vídeo, presa ao arquivo, e conferência depois da execução.
-- Sem estas tabelas o aplicativo segue como antes (só a aprovação da peça). Só o servidor grava.
-- Reversão: apagar as tabelas media_reviews e post_checks.
create table if not exists public.media_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  asset_id uuid not null,
  storage_path text not null,
  -- SHA-256 do arquivo conferido: o armazenamento deixa regravar o mesmo caminho.
  file_hash text not null,
  reviewed_by uuid not null,
  checklist jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (workspace_id, asset_id, storage_path),
  foreign key (workspace_id, asset_id) references public.creative_assets(workspace_id, id) on delete cascade
);
select private.apply_rls('media_reviews', '{owner,commercial_manager,sales,media}', null);

-- Achados depois da execução: só identificadores, nunca texto, nome ou contato.
create table if not exists public.post_checks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  rule text not null,
  subject_type text not null check (subject_type in ('message','email','delivery','publication','job','task')),
  subject_id uuid not null,
  severity text not null check (severity in ('hard','soft')),
  evidence text not null default '',
  -- Nulos quando não se sabe quem produziu.
  agent text, skill_id uuid, process text,
  status text not null default 'open' check (status in ('open','resolved','false_positive')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, rule, subject_id)
);
create index if not exists post_checks_recent on public.post_checks (workspace_id, created_at desc);
select private.apply_rls('post_checks', '{owner,commercial_manager}', null);
