-- 0069: descrição do que a empresa faz, só quando há fonte registrada (aprovado pelo dono em 30/12/2026).
-- Aditiva.
alter table public.companies add column activity_description text;
alter table public.companies add column activity_description_source text;
