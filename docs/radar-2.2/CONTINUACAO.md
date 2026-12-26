# Continuação

## Estado (26/12/2026)
`radar-2.2` local, código em b590ec2 (mais o commit dos documentos), sem push. `main`/produção: 2.1 (67cbfa8), migrações até 0021. `0025` criada e não aplicada. Nenhuma tarefa de código em andamento.

## Próximos comandos
```
git checkout radar-2.2
npm ci && npm run typecheck && npm run lint && npm test && npm run build
VOLUME=1 npx vitest run tests/volume.test.ts --disableConsoleIntercept
```

## Prioridade
1. Dono: backup, Preview, decisão da pausa (itens 1–4 de `ATIVACAO.md`).
2. Homologar H01–H26 no Preview; depois H27 e H28.
3. Código pendente, por risco: WhatsApp agendado na pausa (após decisão); revisão independente das integrações críticas; E2E de navegador no CI e acessibilidade; carteira protegida configurável; atomicidade da cota de mídia; monitor e logs; e-mail no núcleo de conversas; métricas por canal; versões de prompts e cadências; avaliação de qualidade da IA; coleta automática de concorrência; provedor B2B e de prospecção (dependem de contrato).

Regras: sem Opus; migrações só a pedido; nada publicado, gasto ou enviado sem autorização.
