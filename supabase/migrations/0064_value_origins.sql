-- R38-07: origem de cada valor do rascunho (catálogo, fornecedor, regra, digitado), por item e por campo.
-- Fica na linha de custos, que é interna e já tem RLS; a proposta pública não a lê.
-- Aditiva. Sem ela o aplicativo segue como antes e a tela interna mostra a origem como não registrada.
-- Reversão: alter table public.quote_version_costs drop column value_origins;
alter table public.quote_version_costs add column if not exists value_origins jsonb;
