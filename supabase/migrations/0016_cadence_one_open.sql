-- Frente D (proposta, somente aditiva).
-- Garante no banco o que o serviço já confere: uma cadência em andamento por oportunidade.
create unique index if not exists cadence_enrollments_one_open
  on public.cadence_enrollments (workspace_id, opportunity_id) where status in ('active','paused');
