-- 0003: catálogo, site, cotação, proposta, arte, produção e financeiro
create table public.domains (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  host text not null unique check (host = lower(host)),
  verification_token text not null default replace(gen_random_uuid()::text,'-',''),
  verified_at timestamptz,
  allow_embed boolean not null default false
);
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slug text not null,
  name text not null,
  position int not null default 0,
  unique (workspace_id, id),
  unique (workspace_id, slug)
);
create table public.products (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category_id uuid,
  slug text not null,
  code text,
  name text not null,
  description text,
  material text,
  variants jsonb not null default '[]',
  engraving_types text[] not null default '{}',
  custom_fields jsonb not null default '[]',
  photos text[] not null default '{}',
  min_quantity int not null default 1 check (min_quantity > 0),
  published boolean not null default false,
  available boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, slug),
  foreign key (workspace_id, category_id) references public.categories(workspace_id, id) on delete cascade
);
create table public.landing_pages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slug text not null,
  title text not null,
  body text,
  category_id uuid,
  published boolean not null default false,
  unique (workspace_id, slug),
  foreign key (workspace_id, category_id) references public.categories(workspace_id, id) on delete cascade
);
create table public.quote_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  protocol text not null,
  public_ref text not null unique default replace(gen_random_uuid()::text,'-',''),
  idempotency_key text not null,
  opportunity_id uuid,
  product_id uuid,
  name text not null,
  company_name text,
  phone text not null,
  quantity int check (quantity > 0),
  city text,
  needed_by date,
  description text,
  document text,
  origin jsonb not null default '{"channel":"unknown"}',
  whatsapp_clicked_at timestamptz,
  conversation_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, protocol),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade
);
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid,
  quote_request_id uuid,
  storage_path text not null unique,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  created_at timestamptz not null default now(),
  check (storage_path like workspace_id::text || '/%'),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_request_id) references public.quote_requests(workspace_id, id) on delete cascade
);
create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  number int generated always as identity,
  billed_by text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
-- Versão visível ao cliente. Custos ficam em quote_version_costs.
create table public.quote_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_id uuid not null,
  version int not null,
  status text not null default 'draft' check (status in ('draft','published','superseded','approved','changes_requested')),
  items jsonb not null default '[]',
  freight_cents bigint not null default 0 check (freight_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null default 0 check (total_cents >= 0),
  scope text,
  delivery_estimate date,
  valid_until date not null,
  supply_confirmed boolean not null default false,
  needs_margin_approval boolean not null default false,
  margin_approved_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (quote_id, version),
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade
);
create table public.quote_version_costs (
  quote_version_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  supply_cents bigint not null default 0,
  engraving_cents bigint not null default 0,
  other_direct_cents bigint not null default 0,
  packaging_cents bigint not null default 0,
  freight_cost_cents bigint not null default 0,
  margin_bps int not null default 0,
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade
);
create table public.proposal_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_id uuid not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade
);
create table public.proposal_decisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_version_id uuid not null unique,
  decision text not null check (decision in ('approved','changes_requested')),
  decided_by_name text not null,
  comment text,
  decided_at timestamptz not null default now(),
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade
);
create table public.art_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_id uuid not null,
  version int not null,
  storage_path text not null,
  status text not null default 'pending' check (status in ('pending','approved','changes_requested','superseded')),
  token_hash text unique,
  token_expires_at timestamptz,
  decided_by_name text,
  decided_at timestamptz,
  comment text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (quote_id, version),
  check (storage_path like workspace_id::text || '/%'),
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade
);
create table public.production_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  partner_id uuid,
  quote_version_id uuid not null,
  art_version_id uuid not null,
  spec jsonb not null,
  quantity int not null check (quantity > 0),
  due_on date,
  delivery text,
  instructions text,
  status text not null default 'awaiting_supply' check (status in
    ('awaiting_supply','supply_ordered','in_production','quality_check','shipped','delivered','rework','cancelled')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, partner_id) references public.partners(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade,
  foreign key (workspace_id, art_version_id) references public.art_versions(workspace_id, id) on delete cascade
);
create unique index on public.production_orders (quote_version_id) where status <> 'cancelled';
create table public.production_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  order_id uuid not null,
  status text not null,
  note text,
  actor_id uuid default auth.uid(),
  occurred_at timestamptz not null default now(),
  foreign key (workspace_id, order_id) references public.production_orders(workspace_id, id) on delete cascade
);
create table public.finance_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  quote_id uuid not null,
  kind text not null check (kind in ('invoiced','received','cancellation','discount','realized_cost')),
  amount_cents bigint not null check (amount_cents > 0),
  occurred_on date not null default current_date,
  note text,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade
);

-- Versão publicada é imutável: só o status e a aprovação de margem mudam.
create function private.freeze_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (
    (new.items, new.total_cents, new.freight_cents, new.discount_cents, new.scope, new.delivery_estimate, new.valid_until)
    is distinct from
    (old.items, old.total_cents, old.freight_cents, old.discount_cents, old.scope, old.delivery_estimate, old.valid_until)
  ) then raise exception 'Versão publicada não pode ser alterada; crie uma nova versão'; end if;
  if old.status = 'draft' and new.status = 'published' then
    if not new.supply_confirmed then raise exception 'Confirme insumo, personalização e prazo antes de publicar'; end if;
    if new.needs_margin_approval and new.margin_approved_by is null then raise exception 'Margem abaixo do mínimo exige aprovação'; end if;
    update public.quote_versions set status = 'superseded'
      where quote_id = new.quote_id and id <> new.id and status in ('published','approved','changes_requested');
    new.published_at := now();
  end if;
  return new;
end $$;
create trigger freeze_version before update on public.quote_versions for each row execute function private.freeze_version();

-- Ordem de produção só com a versão aprovada e a arte aprovada do mesmo orçamento.
create function private.check_production_order() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.quote_versions v join public.art_versions a on a.quote_id = v.quote_id
     where v.id = new.quote_version_id and a.id = new.art_version_id and v.status = 'approved' and a.status = 'approved') then
    raise exception 'A ordem exige proposta e arte aprovadas na versão vigente';
  end if;
  return new;
end $$;
create trigger check_order before insert or update of quote_version_id, art_version_id on public.production_orders
  for each row execute function private.check_production_order();

-- Aceite atômico pelo link público. Chamado apenas pelo servidor.
create function public.respond_proposal(p_token_hash text, p_version uuid, p_decision text, p_name text, p_comment text)
returns text language plpgsql security invoker set search_path = '' as $$
declare l public.proposal_links; v public.quote_versions;
begin
  select * into l from public.proposal_links where token_hash = p_token_hash for update;
  if not found or l.revoked_at is not null or l.expires_at <= now() then return 'link_invalido'; end if;
  select * into v from public.quote_versions where id = p_version and quote_id = l.quote_id for update;
  if not found then return 'versao_invalida'; end if;
  if v.status = 'approved' and p_decision = 'approved' then return 'ja_registrado'; end if;
  if v.status <> 'published' then return 'versao_superada'; end if;
  if v.valid_until < current_date then return 'proposta_expirada'; end if;
  insert into public.proposal_decisions (workspace_id, quote_version_id, decision, decided_by_name, comment)
    values (v.workspace_id, v.id, p_decision, p_name, p_comment);
  update public.quote_versions set status = p_decision where id = v.id;
  insert into public.audit_log (workspace_id, action, entity, entity_id, detail)
    values (v.workspace_id, p_decision, 'quote_versions', v.id::text, jsonb_build_object('nome', p_name));
  return 'ok';
end $$;
revoke all on function public.respond_proposal(text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.respond_proposal(text,uuid,text,text,text) to service_role;

select private.apply_rls('domains', '{owner,commercial_manager,media}', '{owner}');
select private.apply_rls('categories', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager}');
select private.apply_rls('products', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager}');
select private.apply_rls('landing_pages', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,media}');
select private.apply_rls('quote_requests', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('attachments', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('quotes', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager,sales}');
select private.apply_rls('quote_versions', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager,sales}');
select private.apply_rls('quote_version_costs', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager,sales}');
select private.apply_rls('proposal_links', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('proposal_decisions', '{owner,commercial_manager,sales,finance}', null);
select private.apply_rls('art_versions', '{owner,commercial_manager,sales,production}', '{owner,commercial_manager,sales,production}');
select private.apply_rls('production_orders', '{owner,commercial_manager,sales,production,finance}', '{owner,commercial_manager,production}');
select private.apply_rls('production_events', '{owner,commercial_manager,sales,production}', '{owner,commercial_manager,production}');
select private.apply_rls('finance_entries', '{owner,finance,commercial_manager}', '{owner,finance}');

-- Parceiro fabricante: só as próprias ordens, a arte dessas ordens e o andamento.
create policy orders_partner_read on public.production_orders for select to authenticated
  using (partner_id = private.partner_of(workspace_id));
create policy orders_partner_update on public.production_orders for update to authenticated
  using (partner_id = private.partner_of(workspace_id)) with check (partner_id = private.partner_of(workspace_id));
create policy art_partner_read on public.art_versions for select to authenticated
  using (exists (select 1 from public.production_orders o where o.art_version_id = art_versions.id and o.partner_id = private.partner_of(art_versions.workspace_id)));
create policy pevents_partner_read on public.production_events for select to authenticated
  using (exists (select 1 from public.production_orders o where o.id = order_id and o.partner_id = private.partner_of(production_events.workspace_id)));
create policy pevents_partner_insert on public.production_events for insert to authenticated
  with check (exists (select 1 from public.production_orders o where o.id = order_id and o.partner_id = private.partner_of(production_events.workspace_id)));

-- O parceiro só altera o andamento da ordem.
create function private.partner_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if private.partner_of(old.workspace_id) is not null and
     (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'Parceiro só atualiza o status da ordem';
  end if;
  return new;
end $$;
create trigger partner_guard before update on public.production_orders for each row execute function private.partner_guard();

create trigger audit_orders after insert or update on public.production_orders for each row execute function private.audit();
create trigger audit_links after insert or update on public.proposal_links for each row execute function private.audit();
create trigger audit_finance after insert or update or delete on public.finance_entries for each row execute function private.audit();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('private-files', 'private-files', false, 26214400, array['image/png','image/jpeg','image/webp','application/pdf']),
  ('catalog', 'catalog', true, 5242880, array['image/png','image/jpeg','image/webp']);
-- Arquivos privados: o primeiro segmento do caminho é o workspace. Downloads saem por URL assinada no servidor.
create policy private_files_rw on storage.objects for all to authenticated
  using (bucket_id = 'private-files' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager,sales}'))
  with check (bucket_id = 'private-files' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager,sales}'));
create policy catalog_write on storage.objects for all to authenticated
  using (bucket_id = 'catalog' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager}'))
  with check (bucket_id = 'catalog' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager}'));

-- Aceite vem só do link público (servidor); margem só é aprovada por gestão.
create function private.guard_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.margin_approved_by is not null then raise exception 'Versão nasce como rascunho'; end if;
  else
    if new.status is distinct from old.status and new.status in ('approved','changes_requested') then
      raise exception 'O aceite é registrado pelo link do cliente';
    end if;
    if new.margin_approved_by is distinct from old.margin_approved_by
       and not private.has_role(new.workspace_id, '{owner,commercial_manager}') then
      raise exception 'Somente a gestão aprova margem fora da regra';
    end if;
  end if;
  return new;
end $$;
create trigger guard_version before insert or update on public.quote_versions for each row execute function private.guard_version();
