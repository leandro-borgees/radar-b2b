# Contratos entre frentes

- Banco: `supabase/migrations/0001..0004` já aplicadas. Nenhuma frente escreve no Supabase; mudança de schema é pedida ao diretor (entregue o SQL em `supabase/pending/<frente>.sql`).
- Clientes: `userClient()` (RLS, telas internas), `adminClient()` (worker, webhooks, páginas públicas; sempre filtrar `workspace_id` resolvido no servidor).
- Autorização: `requireContext(roles)` em toda página e server action. Nunca aceitar workspace vindo do cliente.
- Retorno de ações: `done(path, msg)` / `fail(path, msg)` + `<Flash params>`.
- UI: `src/components/ui.tsx`. Português do Brasil. Celular primeiro. Listas com busca, filtro, paginação e estado vazio.
- Dinheiro em centavos (`brl`, `toCents`); datas no fuso da operação (`today`).
- CRM: `src/modules/crm/service.ts`. Jobs: cada frente exporta `jobs: ModuleJobs` em `src/modules/<frente>/jobs.ts`.
- Menu e rotas: `src/lib/roles.ts` (NAV).
- Envio/publicação real: só com `ALLOW_LIVE_*=true` e ação autorizada do operador. Demonstração sempre identificada.
- Provedores: `docs/integracoes.md`. Não inventar campos; marcar o que não foi confirmado.
