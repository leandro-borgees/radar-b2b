-- R3-14: registra o resultado da despublicação automática da página ao cancelar a campanha. Só amplia o check.
-- Sem ela o cancelamento tira a página do ar do mesmo jeito e mostra o resultado, sem guardar o registro.
-- Reversão: delete from public.seasonal_links where kind = 'landing'; e restaurar o check anterior.
alter table public.seasonal_links drop constraint seasonal_links_kind_check;
alter table public.seasonal_links add constraint seasonal_links_kind_check
  check (kind in ('campaign','brief','material','publication','landing'));
