-- 0070: novo status "evidence_pending" (pedido do dono, 03/01/2027) — achado observado no fluxo
-- assistido do LinkedIn cuja URL original não pôde ser capturada ainda. Preserva o achado para
-- revisão/complemento manual depois, sem tratá-lo como lead pronto nem permitir aceitação automática
-- (acceptSignal só opera sobre "new"/"needs_review", então este status fica de fora por construção).
-- Somente aditiva.
--
-- Renumerada de 0065 para 0070 (04/01/2027): o número 0065 já estava ocupado em `main`/produção por
-- "remove_cut_modules" (não relacionada, já aplicada) — `radar-4.0` estava desatualizada sobre o
-- estado real de produção, que já chegou à 0069 em `main`. Conferido antes de aplicar: 0060-0064 são
-- idênticas entre as branches; nenhuma das 0065-0069 de `main` toca `public.signals` nem
-- `signals_status_check`; a constraint em produção, checada ao vivo, ainda é exatamente a de 0012
-- ('new','accepted','dismissed','expired','needs_review') — então esta migração continua segura e
-- independente de todo o histórico 0065-0069 de `main`.

-- Drop+add num único ALTER TABLE (uma instrução, atômica): evita janela em que a tabela fica sem
-- o check constraint caso algo falhe entre as duas operações.
alter table public.signals
  drop constraint signals_status_check,
  add constraint signals_status_check
    check (status in ('new','accepted','dismissed','expired','needs_review','evidence_pending'));
