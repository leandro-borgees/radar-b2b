-- E2 (propostas): piso de margem e prazo pedido no briefing, gravados junto dos custos internos.
-- Somente aditiva e idempotente. A tela ORa o resultado em quote_versions.needs_margin_approval,
-- que o gatilho freeze_version já exige aprovado para publicar.
alter table public.quote_version_costs
  add column if not exists min_margin_bps int check (min_margin_bps between 0 and 10000),
  add column if not exists needed_by date,
  add column if not exists lead_days int check (lead_days >= 0);
