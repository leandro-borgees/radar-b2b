# Radar 3.0 — ponto de continuação (26/12/2026)

Branch local `radar-3.0`, a partir de `main` 8e7bec6. **Sem push, sem deploy, sem migração em produção.**
Prompt de origem: `Prompt_Master_Radar_B2B_3.0_AI_Workforce_Multiagentes.txt` (Downloads do dono).
Regras do dono: no máximo 2 subagentes por vez, Sonnet ou Haiku, sem Opus, cuidando do limite de 5 h.

## Antes de publicar
1. Backup restaurado e staging (o prompt exige).
2. Aplicar 0026–0033. Sem a **0027 toda mudança de anúncio fica bloqueada, inclusive pausar**; sem a 0026 a
   emergência não existe; 0029–0033 sem aplicar escondem Skills, exclusões da meta, briefing e painel de qualidade.
3. Abrir as telas novas no navegador (nenhuma foi aberta): `/skills`, `/comando`, `/resultados`,
   `/configuracoes/qualidade`, carteira.

## Mudanças de comportamento
- Mensagem automática com preço, prazo, desconto ou garantia sem base fica retida e vira tarefa.
- Exceção abaixo do piso de margem: só o proprietário. Custo em branco vira pendência.
- Anonimizar revoga links de proposta e arte em aberto.
- Totais de `/relatorios` podem cair: perdidos, reabertos e cancelados deixam de contar.

## Situação das 18 melhorias
| ID | Situação |
|---|---|
| R3-01 Skills | Núcleo feito. Só leitura; APROVAÇÃO não vincula payload; teste de publicação não usa IA; sem criar do zero |
| R3-02 Diretor | Núcleo feito. Sem fechamento mensal, delegação, margem no score; sem ciclo real |
| R3-12 Funil e meta | Núcleo feito. Sem eventos canônicos, cenários salvos, tempos como gargalo |
| R3-13 Margem | Parcial. Sem pisos por quantidade/segmento; sem revalidar margem ao gerar link e no aceite |
| R3-15 Qualidade | Preflight feito. Sem revisão semântica por IA, pós-execução e anúncios |
| R3-03, 04, 05, 06, 07, 08, 09, 10, 11, 14, 16, 17, 18 | **Não iniciados nesta versão** (há base da 2.2 em vários) |

Nada foi homologado com provedor real (N3/N4) nem em staging (N2): só código com testes locais (N1).

## Próximos passos
1. R3-18 processos e R3-06/07 atendimento e proposta (P0).
2. R3-08 kits, R3-09 memória, R3-14 sazonal; depois R3-03, 04, 05, 17; por fim 10, 11, 16.
3. Fechar Q22-12 (69 requisitos) e a revisão cruzada das áreas de dinheiro, envio e acesso.
