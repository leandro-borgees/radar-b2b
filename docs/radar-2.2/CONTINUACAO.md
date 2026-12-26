# Continuação

## Estado (26/12/2026)
`radar-2.2` local, sem push: e-mail no núcleo (88fb15a), lacunas de mídia, textos, concorrência, IA e relatórios (8e43a25), métricas por canal (0180ef1), acessibilidade (9afec09) e, depois, configuração guiada e verificador de tela no CI. `main`/produção: 2.1 (67cbfa8), migrações até 0021. `0025` criada e não aplicada. Nada homologado nem publicado. Nenhuma tarefa de código em andamento.

## Próximos comandos
```
git checkout radar-2.2
npm ci && npm run typecheck && npm run lint && npm test && npm run build
npm run test:ui   # Chrome/Edge instalado; cerca de 15 minutos
VOLUME=1 npx vitest run tests/volume.test.ts --disableConsoleIntercept
```

## Prioridade
1. Dono: backup, Preview, decisão da pausa (itens 1–4 de `ATIVACAO.md`).
2. Homologar H01–H26 no Preview; depois H27 e H28.
3. Código pendente, por risco: WhatsApp agendado na pausa (após decisão); revisão independente das integrações críticas; rodar o CI no GitHub (exige push autorizado); carteira protegida configurável; monitor e agregação de logs; recortes e prompts ainda fora dos relatórios e do versionamento; provedor B2B e de prospecção (dependem de contrato).

Regras: sem Opus; migrações só a pedido; nada publicado, gasto ou enviado sem autorização.
