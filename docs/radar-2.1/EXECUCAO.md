# Radar 2.1 — execução

Base: `main` em 739b4cb (26/12/2026). Branch de trabalho: `radar-2.1` (local).
Sem autorização nesta sessão para alterar o Supabase real, publicar em `main`, gastar ou enviar mensagens.

## Contratos entre frentes
- Sem Opus; teto Sonnet 5.6; sem fallback silencioso.
- Um runtime só (`src/modules/agents`). Nomes de agentes e ferramentas existentes não mudam.
- Migrações novas, só aditivas, não aplicadas: pesquisa usa `0021_*`, orquestração `0022_*`; depois em sequência.
- Cada frente edita só seus arquivos; commits por caminho; sem push.

## Migrações
Nenhuma é aplicada sem pedido do dono (26/12/2026). Pendente: `0021_research_runs.sql`.

## Frentes e estado
| Onda | Frente | Estado |
|---|---|---|
| 1A | Pesquisa web e motor de oportunidades (seção 5) | código e teste local (d1fd441); sem consulta real |
| 1B | Orquestração real dos agentes (seção 6) | código e teste local (f0141d8); falta estratégia semanal e parte dos agentes no ciclo |
| 2 | Enriquecimento, score, fila; cadências e e-mail (7, 8) | código e teste local (db0fa3a); sem envio real |
| 3 | Atendimento, cotação, catálogo (9) | parcial (7fb771d): sem webchat e sem envio de proposta |
| 4 | Ads e estúdio (10, 11) | em andamento |
| 5 | Parcerias, PNCP, retenção, aprendizado (12, 13) | seção 12: código e teste local, sem busca real nem envio; seção 13 pendente; concorrência sem mudança |
| 6 | Escala, segurança, LGPD, UX (4, 14) | em andamento |
| 7 | Integração, homologação, ativação (15–17) | pendente |
