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
