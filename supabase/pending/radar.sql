-- Radar: opcional. O código funciona sem isto ("próximo passo" fica em event_sources.config).
-- Somente índices para as consultas das telas e do agendador.
create index if not exists opportunities_radar_due on public.opportunities (workspace_id, approach_by);
create index if not exists opportunities_radar_event on public.opportunities (workspace_id, event_id);
create index if not exists participations_company on public.participations (workspace_id, company_id);
create index if not exists source_runs_recent on public.source_runs (workspace_id, source_id, started_at desc);
create index if not exists events_start on public.events (workspace_id, starts_on);
create index if not exists event_sources_due on public.event_sources (next_run_at) where collection_allowed;
