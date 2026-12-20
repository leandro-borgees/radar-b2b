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
