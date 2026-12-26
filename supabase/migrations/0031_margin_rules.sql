-- R3-13: custo pendente, tributos/taxas, piso efetivo e exceção de margem só do proprietário.
-- Aditiva e idempotente. Sem ela o aplicativo segue com o comportamento anterior.
-- Reversão: restaurar private.guard_margin da 0005, remover os gatilhos guard_margin_exception e guard_exception_costs e as três colunas.
alter table public.quote_version_costs
  -- Custos que ninguém informou. Nulo = linha anterior a esta migração.
  add column if not exists pending_costs text[],
  -- Tributos, taxas e comissão calculados; já somados em other_direct_cents.
  add column if not exists fee_cents bigint check (fee_cents >= 0),
  -- Piso efetivo no momento em que o rascunho foi gravado.
  add column if not exists floor_bps int check (floor_bps between 0 and 10000);

-- Verdadeiro quando a versão só pode seguir com exceção: sem custos, custo pendente ou margem abaixo do piso.
create or replace function private.needs_exception(p_ws uuid, p_version uuid, p_items jsonb, p_total bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select coalesce(cardinality(c.pending_costs), 0) > 0 or p_total = 0
      or (p_total - (c.supply_cents + c.engraving_cents + c.other_direct_cents + c.packaging_cents + c.freight_cost_cents)) * 10000
         < p_total * greatest(
             coalesce((select (w.commercial_rules->>'min_margin_bps')::int from public.workspaces w where w.id = p_ws), 0),
             coalesce(c.min_margin_bps, 0), coalesce(c.floor_bps, 0),
             coalesce((select max(pc.min_margin_bps) from public.product_commercials pc
               join public.products p on p.id = pc.product_id and p.workspace_id = pc.workspace_id
               where pc.workspace_id = p_ws and lower(btrim(p.name)) in
                 (select lower(btrim(i->>'description')) from jsonb_array_elements(p_items) i)), 0))
    from public.quote_version_costs c where c.quote_version_id = p_version and c.workspace_id = p_ws
  ), true)
$$;

create or replace function private.guard_margin() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'draft' and new.status = 'published' and (select auth.uid()) is not null then
    if not exists (select 1 from public.quote_version_costs where quote_version_id = new.id) then
      raise exception 'Informe os custos antes de publicar';
    end if;
    if private.needs_exception(new.workspace_id, new.id, new.items, new.total_cents) and (new.margin_approved_by is null
       or not exists (select 1 from public.memberships m
         where m.workspace_id = new.workspace_id and m.user_id = new.margin_approved_by and m.role = 'owner' and m.revoked_at is null)) then
      raise exception 'Margem abaixo do mínimo ou custo pendente exige aprovação do proprietário';
    end if;
  end if;
  if old.status <> 'draft' and new.status = 'draft' then raise exception 'Versão publicada não volta a rascunho'; end if;
  return new;
end $$;

create or replace function private.guard_margin_exception() returns trigger language plpgsql security definer set search_path = '' as $$
declare below boolean;
begin
  if new.margin_approved_by is null then return new; end if;
  if new.margin_approved_by is not distinct from old.margin_approved_by then
    -- A aprovação vale para os números aprovados: quem não é proprietário não os leva para baixo do piso.
    if (select auth.uid()) is not null
       and (new.items, new.total_cents, new.freight_cents, new.discount_cents)
           is distinct from (old.items, old.total_cents, old.freight_cents, old.discount_cents)
       and not private.has_role(new.workspace_id, '{owner}')
       and private.needs_exception(new.workspace_id, new.id, new.items, new.total_cents) then
      raise exception 'Somente o proprietário altera para margem abaixo do mínimo uma proposta já aprovada';
    end if;
    return new;
  end if;
  below := private.needs_exception(new.workspace_id, new.id, new.items, new.total_cents);
  if (select auth.uid()) is not null then
    if new.margin_approved_by <> (select auth.uid()) then raise exception 'A aprovação é registrada em nome de quem aprova'; end if;
    if below and not private.has_role(new.workspace_id, '{owner}') then
      raise exception 'Somente o proprietário autoriza margem abaixo do mínimo ou custo pendente';
    end if;
  end if;
  insert into public.audit_log (workspace_id, actor_id, action, entity, entity_id, detail)
    values (new.workspace_id, new.margin_approved_by, 'margin_exception', 'quote_versions', new.id::text,
      jsonb_build_object('total_cents', new.total_cents, 'discount_cents', new.discount_cents, 'abaixo_do_piso', below));
  return new;
end $$;
drop trigger if exists guard_margin_exception on public.quote_versions;
create trigger guard_margin_exception before update on public.quote_versions
  for each row execute function private.guard_margin_exception();

-- O mesmo vale para os custos de uma versão já aprovada.
create or replace function private.guard_exception_costs() returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.quote_versions;
begin
  if (select auth.uid()) is null or to_jsonb(new) is not distinct from to_jsonb(old) then return null; end if;
  select * into v from public.quote_versions where id = new.quote_version_id;
  if v.margin_approved_by is not null and not private.has_role(v.workspace_id, '{owner}')
     and private.needs_exception(v.workspace_id, v.id, v.items, v.total_cents) then
    raise exception 'Somente o proprietário altera para margem abaixo do mínimo uma proposta já aprovada';
  end if;
  return null;
end $$;
drop trigger if exists guard_exception_costs on public.quote_version_costs;
create trigger guard_exception_costs after update on public.quote_version_costs
  for each row execute function private.guard_exception_costs();
