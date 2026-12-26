-- R3-08/R3-13: custo por fornecedor, faixa e versão; itens que não podem ir no mesmo kit.
-- Aditiva e independente da 0058. Sem ela o aplicativo segue como antes (vale o custo unitário do produto).
-- O piso de margem (0031/0041/0056) não muda: estes dados só informam o custo que o rascunho grava.
-- Reversão: drop table public.product_supplier_costs, public.kit_compatibility;
--           alter table public.quote_version_costs drop column cost_sources;
--           alter table public.product_supply drop column quality_grade;

-- Histórico: cada alteração é uma versão nova do fornecedor; nada é editado nem apagado.
create table public.product_supplier_costs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_id uuid not null,
  supplier text not null check (length(btrim(supplier)) between 1 and 120),
  version int not null check (version > 0),
  min_quantity int not null check (min_quantity > 0),
  cost_cents bigint not null check (cost_cents >= 0),
  preferred boolean not null default false,
  created_at timestamptz not null default now(),
  unique (workspace_id, product_id, supplier, version, min_quantity),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade
);
select private.apply_rls('product_supplier_costs', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager}');
drop policy product_supplier_costs_update on public.product_supplier_costs;
drop policy product_supplier_costs_delete on public.product_supplier_costs;

-- Par de produtos que não vai no mesmo kit. Vale nos dois sentidos.
create table public.kit_compatibility (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_a uuid not null,
  product_b uuid not null,
  reason text not null check (length(btrim(reason)) between 3 and 160),
  created_at timestamptz not null default now(),
  check (product_a <> product_b),
  foreign key (workspace_id, product_a) references public.products(workspace_id, id) on delete cascade,
  foreign key (workspace_id, product_b) references public.products(workspace_id, id) on delete cascade
);
create index on public.kit_compatibility (workspace_id);
select private.apply_rls('kit_compatibility', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager}');

-- De qual fornecedor e versão veio o custo do rascunho. Fica na linha de custos, que os gatilhos já protegem.
alter table public.quote_version_costs add column cost_sources jsonb;

-- Nota de qualidade dada por uma pessoa (1 a 5). Nulo = não informada.
alter table public.product_supply add column quality_grade int check (quality_grade between 1 and 5);
