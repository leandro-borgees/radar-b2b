-- 0053 (R3-07): congela na versão publicada o que o cliente vê além dos valores (logo, texto de impostos,
-- foto e código de cada item) e dá estado próprio à recusa. Aditiva: sem ela a proposta segue o catálogo atual.
-- Nada aqui é custo ou margem.
alter table public.quote_versions add column if not exists public_assets jsonb;

-- Mesmo marcador que o aplicativo grava no comentário da recusa (proposal-public.ts).
alter table public.proposal_decisions add column if not exists declined boolean
  generated always as (coalesce(comment like '[Recusada pelo cliente]%', false)) stored;

create or replace function private.freeze_public_assets() returns trigger language plpgsql security definer set search_path = '' as $$
declare copy text;
begin
  if tg_op = 'UPDATE' and old.status <> 'draft' then
    new.public_assets := old.public_assets;
    return new;
  end if;
  -- Rascunho só guarda a cópia do logo externo feita pelo servidor; o resto é montado ao publicar.
  if new.status <> 'published' then return new; end if;
  copy := new.public_assets->>'logo_copy';
  if copy is not null and left(copy, 37) <> new.workspace_id::text || '/' then copy := null; end if;
  select jsonb_build_object(
      'logo', case
        when w.brand->>'logo_url' like 'https://%' then
          case when copy is null then jsonb_build_object('url', w.brand->>'logo_url') else jsonb_build_object('path', copy) end
        when coalesce(w.brand->>'logo_path', '') <> '' then jsonb_build_object('path', w.brand->>'logo_path')
      end,
      'tax_note', nullif(btrim(w.brand->>'tax_note'), ''),
      'items', coalesce((
        -- Mesma regra da página: produto com o nome do item; sem nome igual, o vinculado.
        select jsonb_agg(jsonb_build_object('photo', p.photo, 'code', p.code) order by i.n)
        from jsonb_array_elements(new.items) with ordinality i(item, n)
        left join lateral (
          select pr.photos[1] as photo, nullif(btrim(pr.code), '') as code from public.products pr
          where pr.workspace_id = new.workspace_id
            and (lower(btrim(pr.name)) = lower(btrim(i.item->>'description')) or pr.id::text = lower(i.item->>'product_id'))
          order by (lower(btrim(pr.name)) = lower(btrim(i.item->>'description'))) desc limit 1
        ) p on true
      ), '[]'::jsonb))
    into new.public_assets from public.workspaces w where w.id = new.workspace_id;
  return new;
end $$;
revoke all on function private.freeze_public_assets() from public, anon, authenticated;
drop trigger if exists freeze_public_assets on public.quote_versions;
create trigger freeze_public_assets before insert or update on public.quote_versions
  for each row execute function private.freeze_public_assets();
