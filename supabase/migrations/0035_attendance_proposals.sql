-- 0035: o link da proposta passa a apontar para uma versão fixa, e o aceite recusa versão superada
-- e usa a data do fuso da operação. Aditiva: sem ela o app continua como antes.
alter table public.proposal_links add column if not exists quote_version_id uuid;
alter table public.proposal_links add constraint proposal_links_version_fk
  foreign key (workspace_id, quote_version_id) references public.quote_versions(workspace_id, id) on delete cascade;

create or replace function public.respond_proposal(p_token_hash text, p_version uuid, p_decision text, p_name text, p_comment text)
returns text language plpgsql security invoker set search_path = '' as $$
declare l public.proposal_links; v public.quote_versions; tz text;
begin
  select * into l from public.proposal_links where token_hash = p_token_hash for update;
  if not found or l.revoked_at is not null or l.expires_at <= now() then return 'link_invalido'; end if;
  select * into v from public.quote_versions where id = p_version and quote_id = l.quote_id for update;
  if not found then return 'versao_invalida'; end if;
  if l.quote_version_id is not null and l.quote_version_id <> v.id then return 'versao_superada'; end if;
  if v.status = 'approved' and p_decision = 'approved' then return 'ja_registrado'; end if;
  if v.status <> 'published' or exists (
    select 1 from public.quote_versions n where n.quote_id = v.quote_id and n.version > v.version
      and n.status in ('published','approved','changes_requested')
  ) then return 'versao_superada'; end if;
  select timezone into tz from public.workspaces where id = v.workspace_id;
  if v.valid_until < (now() at time zone coalesce(tz, 'America/Sao_Paulo'))::date then return 'proposta_expirada'; end if;
  insert into public.proposal_decisions (workspace_id, quote_version_id, decision, decided_by_name, comment)
    values (v.workspace_id, v.id, p_decision, p_name, p_comment);
  update public.quote_versions set status = p_decision where id = v.id;
  insert into public.audit_log (workspace_id, action, entity, entity_id, detail)
    values (v.workspace_id, p_decision, 'quote_versions', v.id::text, jsonb_build_object('nome', p_name));
  return 'ok';
end $$;
revoke all on function public.respond_proposal(text,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.respond_proposal(text,uuid,text,text,text) to service_role;
