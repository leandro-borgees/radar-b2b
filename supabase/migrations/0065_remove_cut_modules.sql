-- Tarefa 8 da simplificação (2026-12-28): remove as tabelas que ficaram órfãs depois de cortar os
-- 15 módulos inteiros (attendance, connectors, director, learning, meetings, partnerships, processes,
-- reactivation, reputation, retention, seasonal, site, skills, studio, tenders) e a recomendação de
-- mídia de ads e o relatório/briefing do diretor dentro de agents/marketing (Tarefas 1-7).
--
-- Conferido por grep em src/ (from("<tabela>")) e pela matriz de RLS: nenhuma tabela aqui listada tem
-- leitor ou escritor no código atual. Tabelas que ainda são lidas ou que seguram uma FK NOT NULL de algo
-- em uso (skills, skill_versions, skill_runs, processes, process_versions, quality_findings,
-- calendar_events, material_visits, retention_actions, social_deliveries etc.) NÃO estão aqui.
--
-- !! Antes de qualquer apply_migration em produção, reconferir de novo a contagem de linhas de cada
-- !! tabela abaixo (select count(*) ...) no Supabase do projeto: se alguma tiver linha, parar e levar
-- !! a decisão ao dono antes de aplicar.
--
-- Não há rollback no repositório; reversão seria reaplicar as migrações originais (0012, 0015, 0029
-- parcial, 0032, 0034 parcial, 0038, 0039, 0040, 0046 parcial, 0049, 0055, 0057, 0060 parcial).

-- Família "site"/landing (0038, 0046, 0055): páginas, versões, aprovações, publicações, experimentos,
-- eventos, blocos e redirecionamentos. A função rename_landing só existe para essas tabelas.
drop function if exists public.rename_landing(uuid, uuid, text);
drop function if exists public.unpublish_landing(uuid, uuid);
drop function if exists public.publish_landing_version(uuid, uuid, uuid);
drop table if exists public.landing_redirects cascade;
drop table if exists public.landing_blocks cascade;
drop table if exists public.landing_events cascade;
drop table if exists public.landing_experiments cascade;
drop table if exists public.landing_publications cascade;
drop table if exists public.landing_approvals cascade;
drop table if exists public.landing_page_versions cascade;
drop table if exists public.landing_pages cascade;

-- Família "connectors"/"meetings" (0039): reuniões e itens sincronizados do Google.
drop table if exists public.meetings cascade;
drop table if exists public.connector_items cascade;
drop table if exists public.connector_resources cascade;

-- Módulo "director" e "learning" (0015, 0032): plano, briefing e relatório do diretor, e os
-- experimentos/mudanças de estratégia que ele conduzia.
drop table if exists public.director_items cascade;
drop table if exists public.director_briefings cascade;
drop table if exists public.director_reports cascade;
drop table if exists public.experiment_assignments cascade;
drop table if exists public.experiments cascade;
drop table if exists public.strategy_changes cascade;

-- Módulo "intel" reduzido (concorrentes) e "partnerships"/"tenders" (0012, 0015):
drop table if exists public.competitor_observations cascade;
drop table if exists public.competitors cascade;
drop table if exists public.partnership_referrals cascade;
drop table if exists public.partnerships cascade;
drop table if exists public.public_tenders cascade;

-- Módulo "reputation" (0040, 0057): avaliações, respostas e depoimentos. O recurso de resposta via
-- social_deliveries (0060) perde só o caminho de resposta a avaliação; publicação de post segue intacta.
drop table if exists public.feedback_testimonials cascade;
drop table if exists public.feedback_replies cascade;
drop table if exists public.feedback_items cascade;

-- Módulo "quality" reduzido (0033): checagens de post e de mídia que saíram de cena.
drop table if exists public.post_checks cascade;
drop table if exists public.media_reviews cascade;

-- "ads" perde a recomendação de mídia pela IA (Tarefa 6, confirmado com o dono).
drop table if exists public.ad_search_terms cascade;
drop table if exists public.ad_recommendations cascade;

-- Módulo "processes" (0034): só a fila de execuções, sem leitor. O catálogo (processes) e as versões
-- (process_versions) continuam existindo porque src/modules/privacy/service.ts ainda os lê e anonimiza.
drop table if exists public.process_runs cascade;

-- Módulo "seasonal" (0037, 0047): planos sazonais e seus passos/links.
drop table if exists public.seasonal_steps cascade;
drop table if exists public.seasonal_links cascade;
drop table if exists public.seasonal_plans cascade;
