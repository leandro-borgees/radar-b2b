-- R3-08 estoque/tipo/tamanho dos itens de kit e R3-11 valores confirmados na revisão da reunião. Aditiva.
-- Sem ela o aplicativo segue como antes: estoque e tamanho aparecem como "não informado".
-- Reversão: drop table public.product_supply;
--           alter table public.opportunities drop column confirmed_quantity, drop column confirmed_budget_cents, drop column confirmed_product_id;
--           alter table public.meetings drop column audio_seconds.

-- Nulo = não informado (nunca zero). Embalagem e serviço são produtos do catálogo, com preço e custo próprios.
create table public.product_supply (
  product_id uuid not null,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'product' check (kind in ('product','packaging','service')),
  stock_quantity int check (stock_quantity >= 0),
  stock_checked_on date,
  size_label text check (length(size_label) between 1 and 120),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, product_id),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade
);
select private.apply_rls('product_supply', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager}');

-- Só o que uma pessoa confirmou. O orçamento é o total do cliente, usado para comparar; nunca vira preço.
alter table public.opportunities
  add column confirmed_quantity int check (confirmed_quantity > 0),
  add column confirmed_budget_cents bigint check (confirmed_budget_cents > 0),
  add column confirmed_product_id uuid,
  add constraint opportunities_confirmed_product_fkey foreign key (workspace_id, confirmed_product_id)
    references public.products(workspace_id, id) on delete set null (confirmed_product_id);

-- Duração lida do próprio arquivo, quando o formato informa.
alter table public.meetings add column audio_seconds int check (audio_seconds > 0);
