-- 0068: guarda o segmento do alvo que capturou a empresa, pra escolher o argumento/mensagem certos na fila.
-- Aditiva.
alter table public.companies add column prospect_segment text;
