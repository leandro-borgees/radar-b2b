# Radar 3.0 — ponto de continuação

Branch local `radar-3.0`, a partir de `main` 8e7bec6. **Nada foi publicado**: sem push, sem deploy, sem migração no Supabase de produção.

Prompt de origem: `Prompt_Master_Radar_B2B_3.0_AI_Workforce_Multiagentes.txt` (pasta Downloads do dono).

## Antes de publicar
- Aplicar as migrações 0026 em diante. Sem a 0027 **toda mudança de anúncio fica bloqueada, inclusive pausar**; sem a 0026 a pausa de emergência não existe.
- O prompt exige backup restaurado e staging antes de migrar produção. Nenhum dos dois existe.

## Situação
Ver `git log main..radar-3.0`. Concluído no código: Q22-01, 04, 05, 10, monitor externo (Q22-03, parcial), R3-01, R3-12, R3-13 (parcial). Em andamento: R3-02, R3-15.
