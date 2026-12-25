-- Bloqueio da carteira protegida desligado a pedido do dono (25/12/2026).
-- Telas, coleta e gatilhos consultam esta função. Os dados da carteira ficam guardados;
-- para religar, restaure o corpo definido na 0002.
create or replace function public.is_company_protected(ws uuid, company uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is not null and not private.is_member(ws) then null else false end
$$;
