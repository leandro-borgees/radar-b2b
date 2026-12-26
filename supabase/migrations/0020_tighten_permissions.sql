-- 0020: fecha permissões excessivas de 0004 e 0011-0019. Só políticas e gatilhos: nenhum dado muda.
-- Os gatilhos valem para a API autenticada; o servidor (sem auth.uid) não é afetado.

-- Histórico e proveniência: o que a tela nunca faz, a API também não faz.
drop policy cadences_delete on public.cadences; -- apagava as mensagens em cascata; use active = false
drop policy contact_evidence_update on public.contact_evidence;
drop policy contact_evidence_delete on public.contact_evidence;
drop policy experiment_assignments_update on public.experiment_assignments;

-- Campanha com autorização do proprietário só ele apaga (a exclusão levava a autorização junto).
drop policy campaigns_delete on public.campaigns;
create policy campaigns_delete on public.campaigns for delete to authenticated using (
  private.has_role(workspace_id, '{owner}') or (private.has_role(workspace_id, '{media}') and not exists (
    select 1 from public.ad_authorizations a where a.workspace_id = campaigns.workspace_id and a.campaign_id = campaigns.id)));

-- Conversa com o assistente: só a própria, e só enquanto a pessoa for do comercial.
drop policy assistant_own on public.assistant_messages;
create policy assistant_own on public.assistant_messages for select to authenticated
  using (user_id = (select auth.uid()) and private.has_role(workspace_id, '{owner,commercial_manager,sales}'));

-- Mensagem: autor é quem está logado; fora do rascunho, só o retorno (result, replied, bounced) muda.
create function private.guard_outreach_history() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    new.actor_id := auth.uid();
  else
    new.actor_id := old.actor_id;
    if old.status <> 'draft' and (
      (to_jsonb(new) - '{status,result}'::text[]) is distinct from (to_jsonb(old) - '{status,result}'::text[])
      or (new.status <> old.status and not (old.status in ('done_manual','sent','simulated') and new.status in ('replied','bounced')))
    ) then
      raise exception 'Mensagem registrada não é reescrita';
    end if;
  end if;
  return new;
end $$;
create trigger guard_outreach_history before insert or update on public.outreach_messages
  for each row execute function private.guard_outreach_history();

create function private.guard_suppression_author() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
  return new;
end $$;
create trigger guard_suppression_author before insert on public.suppressions
  for each row execute function private.guard_suppression_author();

-- "Homologado" é declaração do proprietário. O upsert dispara o insert mesmo quando a linha já existe.
create function private.guard_channel() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null or new.status <> 'homologated' or private.has_role(new.workspace_id, '{owner}') then return new; end if;
  if exists (select 1 from public.channel_configs c
    where c.workspace_id = new.workspace_id and c.channel = new.channel and c.status = 'homologated') then return new; end if;
  raise exception 'Somente o proprietário declara um canal homologado';
end $$;
create trigger guard_channel before insert or update on public.channel_configs
  for each row execute function private.guard_channel();

-- Voltar a rascunho reabriria as variantes (guard_experiment só trava fora do rascunho).
create function private.guard_experiment_draft() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and old.status <> 'draft' and new.status = 'draft' then
    raise exception 'Experimento iniciado não volta a rascunho';
  end if;
  return new;
end $$;
create trigger guard_experiment_draft before update on public.experiments
  for each row execute function private.guard_experiment_draft();

-- Material aprovado: quem não aprova só pode exportar. Vale também para a exclusão em cascata do briefing.
-- O nome ordena depois de guard_creative, então compara o resultado dele.
create function private.guard_creative_lock() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and old.status in ('approved','exported')
     and not private.has_role(old.workspace_id, '{owner,commercial_manager,media}') then
    if tg_op = 'DELETE' then raise exception 'Só quem aprova apaga material aprovado'; end if;
    if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status')
       or (new.status <> old.status and new.status <> 'exported') then
      raise exception 'Só quem aprova altera material aprovado';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger guard_creative_lock before update or delete on public.creative_assets
  for each row execute function private.guard_creative_lock();

-- Responsável pela parceria tem de ser membro ativo da operação.
create function private.guard_partnership_owner() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or new.owner_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.owner_id is not distinct from old.owner_id then return new; end if;
  if not exists (select 1 from public.memberships m
    where m.workspace_id = new.workspace_id and m.user_id = new.owner_id and m.revoked_at is null) then
    raise exception 'Responsável precisa ser membro da operação';
  end if;
  return new;
end $$;
create trigger guard_partnership_owner before insert or update on public.partnerships
  for each row execute function private.guard_partnership_owner();
