-- Pendências da frente de vendas. NÃO aplicado. Revisar antes de virar migração.

-- 1. Aprovação de margem e custos não podem depender só da aplicação (hoje um vendedor
--    consegue, pela API REST, limpar needs_margin_approval ou editar custos publicados).
create function private.guard_margin() returns trigger language plpgsql set search_path = '' as $$
declare min_bps int; cost bigint;
begin
  if old.status = 'draft' and new.status = 'published' and (select auth.uid()) is not null then
    select (commercial_rules->>'min_margin_bps')::int into min_bps from public.workspaces where id = new.workspace_id;
    select supply_cents + engraving_cents + other_direct_cents + packaging_cents + freight_cost_cents into cost
      from public.quote_version_costs where quote_version_id = new.id;
    if cost is null then raise exception 'Informe os custos antes de publicar'; end if;
    if new.margin_approved_by is null and (new.total_cents = 0 or (new.total_cents - cost) * 10000 < coalesce(min_bps, 0) * new.total_cents) then
      raise exception 'Margem abaixo do mínimo exige aprovação';
    end if;
  end if;
  if old.status <> 'draft' and new.status = 'draft' then raise exception 'Versão publicada não volta a rascunho'; end if;
  return new;
end $$;
create trigger guard_margin before update on public.quote_versions for each row execute function private.guard_margin();

create function private.freeze_costs() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.quote_versions where id = coalesce(new.quote_version_id, old.quote_version_id) and status <> 'draft') then
    raise exception 'Custos de versão publicada não podem mudar';
  end if;
  return new;
end $$;
create trigger freeze_costs before insert or update on public.quote_version_costs for each row execute function private.freeze_costs();

-- 2. Verificação de domínio só pelo servidor. Ao aplicar, verifyDomain deve gravar com adminClient.
create function private.guard_domain() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and new.verified_at is not null
     and (tg_op = 'INSERT' or new.verified_at is distinct from old.verified_at or new.host <> old.host) then
    raise exception 'Verificação de domínio é feita pelo servidor';
  end if;
  return new;
end $$;
create trigger guard_domain before insert or update on public.domains for each row execute function private.guard_domain();

-- 3. Produção envia arte; produção e parceiro leem a arte das ordens sem precisar de assinatura admin.
create policy private_art_production_write on storage.objects for insert to authenticated
  with check (bucket_id = 'private-files' and (storage.foldername(name))[2] = 'art'
    and private.has_role(((storage.foldername(name))[1])::uuid, '{production}'));
create policy private_art_read on storage.objects for select to authenticated
  using (bucket_id = 'private-files' and exists (select 1 from public.art_versions a where a.storage_path = name));

-- 4. Parceiro não cancela ordem pela API.
create function private.partner_no_cancel() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' and private.partner_of(old.workspace_id) is not null then
    raise exception 'Cancelamento é feito pela operação';
  end if;
  return new;
end $$;
create trigger partner_no_cancel before update on public.production_orders for each row execute function private.partner_no_cancel();

-- 5. Campos do formulário público que hoje vão concatenados em description.
alter table public.quote_requests
  add column custom_values jsonb not null default '{}',
  add column landing_page_slug text;
