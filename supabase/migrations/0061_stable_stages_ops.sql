-- R38-12/06/14/17. Somente aditiva; o app funciona sem ela (identificação por nome, sem responsável e sem visitas de robô).
-- Reversão: drop trigger stage_key on public.funnel_stages; drop trigger activity_stage on public.activities;
--   drop trigger guard_experiment_approval on public.experiments;
--   drop function private.set_stage_key(), private.set_activity_stage(), private.guard_experiment_approval();
--   alter table public.funnel_stages drop column key; alter table public.activities drop column stage_id;
--   alter table public.opportunities drop column delivery_destination;
--   alter table public.seasonal_steps drop column owner_id, drop column owner_agent;
--   e recriar count_material_visit como na 0046 antes de: alter table public.material_visits drop column robot_visits.

-- Etapa com identidade estável: renomear não muda funil, cadência nem aceite.
alter table public.funnel_stages add column key text
  check (key in ('entry','contact','qualified','quote','proposal','negotiation'));
create unique index funnel_stages_key on public.funnel_stages (workspace_id, key) where key is not null;

update public.funnel_stages set key = case name
  when 'Oportunidade' then 'entry' when 'Contato iniciado' then 'contact' when 'Qualificada' then 'qualified'
  when 'Cotação' then 'quote' when 'Proposta enviada' then 'proposal' when 'Negociação' then 'negotiation' end;

create function private.set_stage_key() returns trigger language plpgsql set search_path = '' as $$
declare wanted text;
begin
  if tg_op = 'UPDATE' then
    if (select auth.uid()) is not null and new.key is distinct from old.key then
      raise exception 'A identidade da etapa não muda';
    end if;
    return new;
  end if;
  wanted := coalesce(new.key, case new.name
    when 'Oportunidade' then 'entry' when 'Contato iniciado' then 'contact' when 'Qualificada' then 'qualified'
    when 'Cotação' then 'quote' when 'Proposta enviada' then 'proposal' when 'Negociação' then 'negotiation' end);
  if wanted is not null and not exists (select 1 from public.funnel_stages where workspace_id = new.workspace_id and key = wanted) then
    new.key := wanted;
  else
    new.key := null;
  end if;
  return new;
end $$;
create trigger stage_key before insert or update of key on public.funnel_stages
  for each row execute function private.set_stage_key();

-- Histórico de etapa ligado ao id: o nome gravado continua sendo o da época.
alter table public.activities add column stage_id uuid;
update public.activities a set stage_id = s.id from public.funnel_stages s
  where a.kind = 'stage' and s.workspace_id = a.workspace_id and s.name = a.body;
create function private.set_activity_stage() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind = 'stage' and new.stage_id is null then
    select id into new.stage_id from public.funnel_stages where workspace_id = new.workspace_id and name = new.body;
  end if;
  return new;
end $$;
create trigger activity_stage before insert on public.activities
  for each row execute function private.set_activity_stage();

-- Destino informado pelo cliente (cidade ou local de entrega).
alter table public.opportunities add column delivery_destination text check (length(delivery_destination) <= 300);

-- Responsável de cada passo sazonal: uma pessoa da operação ou um agente. Estado e prazo saem de done_at e due_on.
alter table public.seasonal_steps add column owner_id uuid;
alter table public.seasonal_steps add column owner_agent text check (length(owner_agent) between 1 and 40);

-- Experimento: só o proprietário aprova, a aprovação fixa o que foi visto e a reversão não se apaga.
create function private.guard_experiment_approval() returns trigger language plpgsql set search_path = '' as $$
declare approval jsonb := new.result->'approval';
begin
  if (select auth.uid()) is null then return new; end if;
  -- Nasce sempre como rascunho sem aprovação: senão a regra da mudança seria contornada na inclusão.
  if tg_op = 'INSERT' then
    if new.status <> 'draft' or approval is not null or new.result->'rollback' is not null then
      raise exception 'Experimento nasce como rascunho, sem aprovação';
    end if;
    return new;
  end if;
  if approval is not null and approval is distinct from old.result->'approval'
      and (not private.has_role(new.workspace_id, '{owner}') or approval->>'by' is distinct from (select auth.uid())::text) then
    raise exception 'Somente o proprietário aprova o experimento';
  end if;
  if old.result->'rollback' is not null and new.result->'rollback' is distinct from old.result->'rollback' then
    raise exception 'A reversão registrada não muda';
  end if;
  if old.status <> 'draft' and coalesce(new.result->'config', '{}'::jsonb) is distinct from coalesce(old.result->'config', '{}'::jsonb) then
    raise exception 'Experimento iniciado não muda: crie uma nova versão';
  end if;
  if new.status = 'running' and old.status <> 'running' and (new.result->'rollback' is not null or approval->'pin' is distinct from
      jsonb_build_object('hypothesis', new.hypothesis, 'metric', new.metric, 'variants', new.variants,
        'min_sample', new.min_sample, 'config', coalesce(new.result->'config', '{}'::jsonb))) then
    raise exception 'O experimento precisa de aprovação antes de iniciar';
  end if;
  return new;
end $$;
create trigger guard_experiment_approval before insert or update on public.experiments
  for each row execute function private.guard_experiment_approval();

-- Visitas: estimativa de pessoas (visits) separada dos robôs óbvios. Nulo = não medido.
alter table public.material_visits add column robot_visits int check (robot_visits >= 0);
alter table public.material_visits drop constraint material_visits_visits_check;
alter table public.material_visits add constraint material_visits_visits_check check (visits >= 0);
drop function public.count_material_visit(uuid, uuid, text, date);
create function public.count_material_visit(p_ws uuid, p_material uuid, p_slug text, p_day date, p_robot boolean default false)
returns void language sql security invoker set search_path = '' as $$
  insert into public.material_visits as v (workspace_id, material_id, slug, day, visits, robot_visits)
  values (p_ws, p_material, p_slug, p_day, case when p_robot then 0 else 1 end, case when p_robot then 1 else 0 end)
  on conflict (workspace_id, material_id, day) do update
    set visits = v.visits + excluded.visits, robot_visits = coalesce(v.robot_visits, 0) + excluded.robot_visits;
$$;
revoke all on function public.count_material_visit(uuid, uuid, text, date, boolean) from public, anon, authenticated;
grant execute on function public.count_material_visit(uuid, uuid, text, date, boolean) to service_role;
