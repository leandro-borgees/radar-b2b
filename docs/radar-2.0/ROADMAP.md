# Roteiro — Radar 2.0

Branch `radar-2.0` (local; `main` publica em produção, não enviar sem autorização).

## Situação em 25/12/2026

| Etapa | Situação |
|---|---|
| Migrações 0011–0015, testes de RLS em PGlite | Feito e commitado. **Não aplicadas no Supabase.** |
| Runtime dos agentes, aprovações, orçamento de IA, roteamento de modelos, navegação | Feito e commitado |
| Contratos entre frentes (`CONTRATOS.md`) | Feito |
| Lote 1: A (telas de IA), B (radar), C (empresas/contatos), D (score/cadências) | Em execução |
| Lote 2: E1 (atendimento), E2 (catálogo/kits), F (marketing) | Aguardando |
| Lote 3: G (estúdio), H1 (parcerias/licitações), H2 (retenção/aprendizado) | Aguardando |
| I: auditoria de segurança e integração, E2E, documentação final | Aguardando |

As frentes rodam em lotes para não estourar o limite de uso (pedido do dono).

## Como retomar

1. `git status` e `git log` em `radar-2.0`; o que não está commitado é trabalho de frente em andamento.
2. Cada frente tem o escopo nas seções do prompt master indicadas em `CONTRATOS.md`.
3. Depois de cada lote: `npm test`, `npm run lint`, `npm run typecheck`, `npm run build` (com variáveis de ambiente) e um commit por frente.

## Modelos

Opus proibido pelo dono (25/12/2026), também dentro do produto. Teto: Claude Sonnet 5.6. Direção, frentes e auditoria em Sonnet; documentação em Haiku.
