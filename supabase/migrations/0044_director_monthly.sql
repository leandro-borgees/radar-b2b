-- R3-02: fechamento mensal do diretor. Somente amplia os tipos aceitos em director_briefings.
-- Sem ela o briefing diário e a revisão semanal seguem iguais; só o fechamento mensal não é gravado.
-- Reversão: apagar as linhas 'monthly' e restaurar o check com ('daily','weekly').
alter table public.director_briefings drop constraint if exists director_briefings_kind_check;
alter table public.director_briefings add constraint director_briefings_kind_check check (kind in ('daily','weekly','monthly'));
