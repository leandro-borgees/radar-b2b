-- 0019: quem aprovou ou conferiu é sempre quem fez a ação, nunca um valor enviado pela API. Somente aditiva.
-- O servidor (sem auth.uid) não é afetado.

-- Roda depois de guard_creative (ordem alfabética), que grava o aprovador numa aprovação nova.
create function private.guard_creative_authorship() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null or (new.status = 'approved' and old.status <> 'approved') then return new; end if;
  if new.approved_by is not null and (new.approved_by, new.approved_at) is distinct from (old.approved_by, old.approved_at) then
    new.approved_by := old.approved_by; new.approved_at := old.approved_at;
  end if;
  return new;
end $$;
create trigger guard_creative_authorship before update on public.creative_assets
  for each row execute function private.guard_creative_authorship();

-- guard_tender só cobre update: a inserção pela API também não escolhe quem verificou.
create function private.guard_tender_authorship() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    new.eligibility_checked_by := case when new.eligibility = 'verified' then auth.uid() end;
  elsif new.eligibility_checked_by is distinct from old.eligibility_checked_by
    and not (new.eligibility = 'verified' and old.eligibility <> 'verified') then
    new.eligibility_checked_by := old.eligibility_checked_by;
  end if;
  return new;
end $$;
create trigger guard_tender_authorship before insert or update on public.public_tenders
  for each row execute function private.guard_tender_authorship();
