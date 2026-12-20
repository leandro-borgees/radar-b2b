-- 0006: correções da revisão de segurança.
-- A1: apagar em cascata dados operacionais não é permitido pela API.
do $$ declare t text; begin
  foreach t in array array['companies','contacts','opportunities','activities','quotes','quote_versions',
    'quote_version_costs','quote_requests','proposal_links','art_versions','production_orders','production_events',
    'conversations','messages','sequences','events','participations','attachments','partners','products','categories'] loop
    execute format('drop policy if exists %I on public.%I', t||'_delete', t);
  end loop;
end $$;

-- A2: caminho de arte estrito (sem "..", "%2e" ou "\").
alter table public.art_versions add constraint art_path_strict check (
  storage_path ~ ('^' || workspace_id::text || '/art/[0-9a-f-]{36}/[0-9a-f-]{36}\.(png|jpg|jpeg|webp|pdf)$'));
alter table public.attachments add constraint attachment_path_strict check (position('..' in storage_path) = 0 and position('%' in storage_path) = 0 and position(chr(92) in storage_path) = 0);

-- A3: só o servidor marca uma conexão como verificada.
create function private.guard_connection() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if new.status = 'connected' and (tg_op = 'INSERT' or old.status <> 'connected'
     or new.external_account_id <> old.external_account_id) then
    raise exception 'A verificação da conexão é feita pelo servidor';
  end if;
  return new;
end $$;
create trigger guard_connection before insert or update on public.connections for each row execute function private.guard_connection();

-- A4: decisão de arte só pelo link do cliente; arquivo de arte não é sobrescrito.
create function private.guard_art() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.decided_at is not null or new.decided_by_name is not null then
      raise exception 'Arte nasce pendente';
    end if;
  elsif (new.storage_path, new.quote_id, new.version, new.decided_at, new.decided_by_name, new.comment)
        is distinct from (old.storage_path, old.quote_id, old.version, old.decided_at, old.decided_by_name, old.comment)
     or (new.status <> old.status and new.status <> 'superseded') then
    raise exception 'A decisão de arte vem do link do cliente';
  end if;
  return new;
end $$;
create trigger guard_art before insert or update on public.art_versions for each row execute function private.guard_art();
drop policy private_files_rw on storage.objects;
create policy private_files_read on storage.objects for select to authenticated
  using (bucket_id = 'private-files' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager,sales}'));
create policy private_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'private-files' and private.has_role(((storage.foldername(name))[1])::uuid, '{owner,commercial_manager,sales}'));

-- A5: versão publicada não reabre; margem aprovada não é reaproveitada.
create function private.guard_version_reuse() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if old.status <> 'draft' and new.status <> old.status and new.status <> 'superseded' then
    raise exception 'Versão publicada não reabre';
  end if;
  if old.margin_approved_by is not null and new.margin_approved_by is not null
     and (new.items, new.total_cents, new.freight_cents, new.discount_cents)
         is distinct from (old.items, old.total_cents, old.freight_cents, old.discount_cents)
     and not private.has_role(old.workspace_id, '{owner,commercial_manager}') then
    raise exception 'Margem aprovada: somente a gestão altera';
  end if;
  return new;
end $$;
create trigger guard_version_reuse before update on public.quote_versions for each row execute function private.guard_version_reuse();
create function private.guard_approved_costs() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and exists (select 1 from public.quote_versions v where v.id = new.quote_version_id and v.margin_approved_by is not null)
     and not private.has_role(new.workspace_id, '{owner,commercial_manager}') then
    raise exception 'Margem aprovada: somente a gestão altera custos';
  end if;
  return new;
end $$;
create trigger guard_approved_costs before insert or update on public.quote_version_costs for each row execute function private.guard_approved_costs();

-- A6: trocar o telefone não apaga o descadastro.
create function private.guard_opt_out_phone() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and old.whatsapp_permission = 'opted_out' and new.phone is distinct from old.phone
     and not private.has_role(old.workspace_id, '{owner,commercial_manager}') then
    raise exception 'Somente a gestão altera o telefone de um contato descadastrado';
  end if;
  return new;
end $$;
create trigger guard_opt_out_phone before update on public.contacts for each row execute function private.guard_opt_out_phone();

-- A8: autoria do convite não é informada pelo cliente.
create function private.invite_author() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null then new.created_by := (select auth.uid()); end if;
  return new;
end $$;
create trigger invite_author before insert on public.invites for each row execute function private.invite_author();

-- A9: job que esgotou tentativas e ficou preso vira falha.
create or replace function public.claim_jobs(batch int)
returns setof public.jobs language sql security invoker set search_path = '' as $$
  update public.jobs set status = 'failed', last_error = coalesce(last_error, 'Interrompido após o limite de tentativas')
    where status = 'running' and locked_at < now() - interval '10 minutes' and attempts >= max_attempts;
  update public.jobs j set status = 'running', locked_at = now(), attempts = j.attempts + 1
  where j.id in (select id from public.jobs
    where ((status = 'pending' and run_at <= now()) or (status = 'running' and locked_at < now() - interval '10 minutes'))
      and attempts < max_attempts
    order by run_at for update skip locked limit batch)
  returning j.*
$$;
