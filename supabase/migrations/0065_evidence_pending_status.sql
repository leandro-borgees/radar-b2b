-- 0065: novo status "evidence_pending" (pedido do dono, 03/01/2027) — achado observado no fluxo
-- assistido do LinkedIn cuja URL original não pôde ser capturada ainda. Preserva o achado para
-- revisão/complemento manual depois, sem tratá-lo como lead pronto nem permitir aceitação automática
-- (acceptSignal só opera sobre "new"/"needs_review", então este status fica de fora por construção).
-- Somente aditiva; não aplicada em produção nesta tarefa (CLAUDE.md: migração exige pedido do dono).

alter table public.signals drop constraint signals_status_check;
alter table public.signals add constraint signals_status_check
  check (status in ('new','accepted','dismissed','expired','needs_review','evidence_pending'));
