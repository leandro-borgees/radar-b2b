-- R3-13: regras de margem por segmento, quantidade e campanha com alçada, e vencimento do faturado.
-- Aditiva. As regras só elevam a exigência: o piso das migrações 0031/0041 continua valendo sem mudança
-- (abaixo dele, só o proprietário). Sem ela o aplicativo segue como antes.
-- Reversão: apagar os gatilhos guard_margin_policy e guard_policy_costs, a tabela margin_policies e finance_entries.due_on.
create table public.margin_policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) between 2 and 80),
  min_margin_bps int not null check (min_margin_bps between 1 and 10000),
  segment text check (length(btrim(segment)) between 1 and 80),
  campaign text check (length(btrim(campaign)) between 1 and 120),
  -- Comparadas com o item de maior quantidade da proposta.
  min_quantity int check (min_quantity > 0),
  max_quantity int check (max_quantity > 0),
  -- Quem aprova margem abaixo desta regra (e acima do piso geral).
  approver text not null default 'owner' check (approver in ('owner','commercial_manager')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (coalesce(segment, campaign, min_quantity::text, max_quantity::text) is not null),
  check (max_quantity is null or min_quantity is null or max_quantity >= min_quantity)
);
create index on public.margin_policies (workspace_id);
-- Quem monta proposta precisa ler, ou a tela mostraria um piso menor.
select private.apply_rls('margin_policies', '{owner,commercial_manager,sales,finance}', '{owner}');

-- Verdadeiro quando alguma regra aplicável fica sem cumprir e `p_user` não tem alçada para liberá-la.
create function private.policy_blocks(p_ws uuid, p_quote uuid, p_version uuid, p_items jsonb, p_total bigint, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with deal as (
    select lower(btrim(c.segment)) as segment,
      lower(btrim(coalesce(nullif(o.attributed_origin->>'utm_campaign', ''), o.attributed_origin->>'campaign_id'))) as campaign
    from public.quotes q
    join public.opportunities o on o.id = q.opportunity_id and o.workspace_id = q.workspace_id
    left join public.companies c on c.id = o.company_id and c.workspace_id = o.workspace_id
    where q.id = p_quote and q.workspace_id = p_ws
  ), qty as (
    select coalesce(max((i->>'quantity')::numeric), 0) as n from jsonb_array_elements(p_items) i
  )
  select exists (
    select 1 from public.margin_policies p cross join deal cross join qty
    join public.quote_version_costs k on k.quote_version_id = p_version and k.workspace_id = p_ws
    where p.workspace_id = p_ws and p.active
      and (p.segment is null or lower(btrim(p.segment)) = deal.segment)
      and (p.campaign is null or lower(btrim(p.campaign)) = deal.campaign)
      and (p.min_quantity is null or qty.n >= p.min_quantity)
      and (p.max_quantity is null or qty.n <= p.max_quantity)
      and (p_total - (k.supply_cents + k.engraving_cents + k.other_direct_cents + k.packaging_cents + k.freight_cost_cents)) * 10000
          < p_total * p.min_margin_bps
      and not exists (select 1 from public.memberships m
        where m.workspace_id = p_ws and m.user_id = p_user and m.revoked_at is null
          and (m.role = 'owner' or (p.approver = 'commercial_manager' and m.role = 'commercial_manager')))
  )
$$;

create function private.guard_margin_policy() returns trigger language plpgsql security definer set search_path = '' as $$
declare who uuid;
begin
  if (select auth.uid()) is null then return new; end if;
  if old.status = 'draft' and new.status = 'published' then who := new.margin_approved_by;
  elsif new.margin_approved_by is null then return new;
  elsif new.margin_approved_by is distinct from old.margin_approved_by then who := new.margin_approved_by;
  elsif (new.items, new.total_cents) is distinct from (old.items, old.total_cents) then who := (select auth.uid());
  else return new;
  end if;
  if private.policy_blocks(new.workspace_id, new.quote_id, new.id, new.items, new.total_cents, who) then
    raise exception 'Margem abaixo de uma regra por segmento, quantidade ou campanha: falta aprovação de quem tem alçada';
  end if;
  return new;
end $$;
create trigger guard_margin_policy before update on public.quote_versions
  for each row execute function private.guard_margin_policy();

-- Custos alterados depois da aprovação não podem furar a regra.
create function private.guard_policy_costs() returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.quote_versions;
begin
  if (select auth.uid()) is null or to_jsonb(new) is not distinct from to_jsonb(old) then return null; end if;
  select * into v from public.quote_versions where id = new.quote_version_id;
  if v.margin_approved_by is not null
     and private.policy_blocks(v.workspace_id, v.quote_id, v.id, v.items, v.total_cents, (select auth.uid())) then
    raise exception 'Margem abaixo de uma regra por segmento, quantidade ou campanha: falta aprovação de quem tem alçada';
  end if;
  return null;
end $$;
create trigger guard_policy_costs after update on public.quote_version_costs
  for each row execute function private.guard_policy_costs();

-- Vencimento do que foi faturado: sem ele não há como afirmar atraso.
alter table public.finance_entries add column due_on date check (due_on is null or kind = 'invoiced');
