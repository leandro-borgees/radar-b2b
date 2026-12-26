# Radar 2.1 — execução

Base: `main` em 739b4cb (26/12/2026). Branch de trabalho: `radar-2.1` (local).
Sem autorização nesta sessão para alterar o Supabase real, publicar em `main`, gastar ou enviar mensagens.

## Contratos entre frentes
- Sem Opus; teto Sonnet 5.6; sem fallback silencioso.
- Um runtime só (`src/modules/agents`). Nomes de agentes e ferramentas existentes não mudam.
- Migrações novas, só aditivas, não aplicadas: pesquisa usa `0021_*`, orquestração `0022_*`; depois em sequência.
- Cada frente edita só seus arquivos; commits por caminho; sem push.

## Frentes e estado
| Onda | Frente | Estado |
|---|---|---|
| 1A | Pesquisa web e motor de oportunidades (seção 5) | em andamento |
| 1B | Orquestração real dos agentes (seção 6) | em andamento |
| 2 | Enriquecimento, score, fila; cadências e e-mail (7, 8) | pendente |
| 3 | Atendimento, cotação, catálogo (9) | pendente |
| 4 | Ads e estúdio (10, 11) | pendente |
| 5 | Parcerias, PNCP, retenção, aprendizado (12, 13) | pendente |
| 6 | Escala, segurança, LGPD, UX (4, 14) | pendente |
| 7 | Integração, homologação, ativação (15–17) | pendente |
