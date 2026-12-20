-- 0005: endurecimento pedido pelas frentes (revisado pelo diretor)
-- Frente CRM. NÃO APLICADO e não testado: revisar antes. Leva ao banco regras que hoje só existem no app
-- (o RLS atual permite que um vendedor as contorne chamando a API diretamente).

-- 1. Remover etapa não pode apagar oportunidades. NO ACTION ainda permite excluir o workspace inteiro.
alter table public.opportunities drop constraint opportunities_workspace_id_stage_id_fkey;
alter table public.opportunities add constraint opportunities_workspace_id_stage_id_fkey
  foreign key (workspace_id, stage_id) references public.funnel_stages(workspace_id, id) on delete no action;

-- 2. Identificadores de conta protegida só mudam pela gestão.
create function private.guard_protected_company() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null
     and (new.name, new.document, new.domain, new.aliases) is distinct from (old.name, old.document, old.domain, old.aliases)
     and not private.has_role(old.workspace_id, '{owner,commercial_manager}')
     and public.is_company_protected(old.workspace_id, old.id) then
    raise exception 'Conta protegida: somente a gestão altera o cadastro';
  end if;
  return new;
end $$;
create trigger guard_protected_company before update on public.companies
  for each row execute function private.guard_protected_company();

-- 3. Primeira origem imutável; origem fixada e liberação de triagem só pela gestão.
create function private.guard_opportunity() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.company_id is not null and public.is_company_protected(new.workspace_id, new.company_id) then
      new.needs_triage := true;
    end if;
    return new;
  end if;
  if new.first_origin is distinct from old.first_origin then raise exception 'A primeira origem não muda'; end if;
  if (new.attributed_origin is distinct from old.attributed_origin or (old.needs_triage and not new.needs_triage))
     and not private.has_role(old.workspace_id, '{owner,commercial_manager}') then
    raise exception 'Somente a gestão altera a origem fixada ou conclui a triagem';
  end if;
  return new;
end $$;
create trigger guard_opportunity before insert or update on public.opportunities
  for each row execute function private.guard_opportunity();

-- 4. Só a gestão reativa um contato descadastrado.
create function private.guard_opt_out() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and old.whatsapp_permission = 'opted_out' and new.whatsapp_permission <> 'opted_out'
     and not private.has_role(old.workspace_id, '{owner,commercial_manager}') then
    raise exception 'Somente a gestão reativa um contato descadastrado';
  end if;
  return new;
end $$;
create trigger guard_opt_out before update on public.contacts for each row execute function private.guard_opt_out();
-- Pendente (frente de anúncios). NÃO aplicado. Endurecimento; o código funciona sem ele.
-- 1) Aprovação também cai ao trocar conta ou nome (hoje o app recalcula o hash na publicação).
-- 2) Usuário autenticado não altera o ID externo nem a configuração efetiva.
create function private.guard_campaign_ads() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null
     and (new.external_id, new.effective_config) is distinct from (old.external_id, old.effective_config) then
    raise exception 'ID externo e configuração efetiva são gravados pelo servidor';
  end if;
  if (new.connection_id, new.name) is distinct from (old.connection_id, old.name) then
    new.approved_hash := null; new.approved_by := null; new.approved_at := null;
    if new.status = 'approved' then new.status := 'draft'; end if;
  end if;
  return new;
end $$;
create trigger guard_campaign_ads before update on public.campaigns
  for each row execute function private.guard_campaign_ads();

-- 3) Um evento de conversão por oportunidade e tipo, mesmo entre provedores.
create unique index conversion_events_one_per_kind on public.conversion_events (workspace_id, opportunity_id, kind);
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

-- Rascunhos editáveis da fila de reativação (a fila em si é calculada).
create table public.reactivation_drafts (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid not null,
  body text not null check (length(body) <= 2000),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, company_id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);
select private.apply_rls('reactivation_drafts', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
-- Pedido ao diretor (opcional; o código funciona sem). Uma automação por tipo em cada operação.
create unique index if not exists automations_workspace_kind_key on public.automations (workspace_id, kind);
-- Radar: opcional. O código funciona sem isto ("próximo passo" fica em event_sources.config).
-- Somente índices para as consultas das telas e do agendador.
create index if not exists opportunities_radar_due on public.opportunities (workspace_id, approach_by);
create index if not exists opportunities_radar_event on public.opportunities (workspace_id, event_id);
create index if not exists participations_company on public.participations (workspace_id, company_id);
create index if not exists source_runs_recent on public.source_runs (workspace_id, source_id, started_at desc);
create index if not exists events_start on public.events (workspace_id, starts_on);
create index if not exists event_sources_due on public.event_sources (next_run_at) where collection_allowed;

-- Mensagens: o usuário só registra notas e contatos manuais; envio e status são do servidor.
create function private.guard_message() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and (tg_op = 'UPDATE' or new.status <> 'recorded' or new.direction not in ('note','manual_log') or new.provider_message_id is not null) then
    raise exception 'Envio e status de mensagens são registrados pelo servidor';
  end if;
  return new;
end $$;
create trigger guard_message before insert or update on public.messages for each row execute function private.guard_message();
