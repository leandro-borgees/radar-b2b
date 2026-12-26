# Prompt de continuação — Radar B2B 2.0 (estado em 26/12/2026)

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Use `../radar-2.1/CONTINUACAO.md`.

Cole este texto numa sessão nova, aberta em `C:\Users\User\OneDrive\Documentos\radar-b2b`.

---

Você vai continuar a evolução do Radar B2B 2.0. A especificação completa é
`C:\Users\User\Downloads\Prompt_Master_Radar_B2B_2.0_Multiagentes.txt` (12 fases).
**Não recomece nada**: quase tudo tem código publicado. Comece por este resumo, `git log`
e `docs/radar-2.0/HOMOLOGACAO.md`. Leia só as partes do prompt master ligadas à tarefa da vez.

## Regras de trabalho

- **Opus proibido**, no desenvolvimento e dentro do produto. Teto: Sonnet 5.6; Haiku para tarefas simples.
- Economize o limite de 5 horas: no máximo 2 subagentes ao mesmo tempo, em arquivos que não colidam.
  Não use a ferramenta advisor.
- Leia `AGENTS.md` (este Next.js 16 difere do conhecido; ver `node_modules/next/dist/docs`) e
  `docs/radar-2.0/CONTRATOS.md`.
- Push em `main` publica em produção. Os dados do Supabase são reais; nunca trate como teste.
- Autorizações da sessão anterior não valem sozinhas nesta. Minhas autorizações para esta sessão:
  `[preencher: pode ou não alterar o Supabase; pode ou não publicar no main]`.
- Não inventar preços, dados da Ageu, integrações homologadas ou resultados.

## Operação

Ageu Brindes (Barueri/SP, https://ageubrindes.com.br/), prioridade Zona Leste sem excluir a Grande
São Paulo. Um operador. A plataforma continua genérica e multiempresa.

## Onde as coisas estão

- Repositório: https://github.com/leandro-borgees/radar-b2b — `main` e `radar-2.0` alinhados (commit `739b4cb`).
- Produção: https://radar-b2b-ruddy.vercel.app (Vercel, projeto `radar-b2b`).
- Supabase: projeto `yodayfgscugxkakkmvcp`, migrações **0001 a 0020 aplicadas**. Conferido contra um banco
  local montado pelos arquivos: tudo igual, exceto um comentário na função `private.bind_art_version` (0007).
- Prévias da Vercel dos branches falham no build: o ambiente Preview não tem as variáveis do Supabase.
- Verificação antes de publicar: typecheck, lint, 656 testes (1 pulado, 1 todo) e build com variáveis fictícias.

## O que foi feito

1. **Fase 1:** runtime de agentes, registro de 13 agentes, fila, aprovações com hash e prazo, orçamento de IA,
   central de comando, Radar IA, pausa geral (agora também adia os jobs automáticos).
2. **Fase 2:** sinais, fontes, deduplicação, calendário 2027, concorrência, importação CSV, leitura de URL.
3. **Fase 3:** enriquecimento com evidência por campo, validação, supressão, dossiê.
4. **Fases 4 e 5:** lead score (A/B/C), central comercial, SLA de 15 min, aviso de lead novo dentro do sistema,
   cadências D0/D3/D7/D12 sem envio automático.
5. **Fase 6:** atendimento com IA, base de conhecimento, simulador, transferência para pessoa.
6. **Fase 7:** canais, atribuição, relatório de marketing, recomendações e autorizações de anúncio.
7. **Fase 8:** estúdio criativo, verificação de alegações, imagem paga só com aprovação.
8. **Fase 9:** kits, briefing de cotação, piso de margem, mockups, fila de pendências do catálogo.
9. **Fase 10:** parcerias; editais, PCA, atas e contratos do PNCP.
10. **Fases 11 e 12:** carteira (sem contar pedido em dobro quando o par é claro), retenção, resultados,
    experimentos, simulador, relatórios do diretor.
11. **Segurança:** auditoria; matriz de RLS por papel (36 tabelas novas, 7 papéis); migrações 0019 e 0020.
12. **Testes:** roteiros 1 a 14 em `tests/e2e/`; todas as telas abertas em 1280px e 375px sobre um Supabase
    falso local (`tests/ui/`); menu móvel; telas pesadas carregando menos dados.
13. **Modelos:** produto limitado a Sonnet/Haiku, sem fallback para outro modelo.
14. **Docs:** `docs/radar-2.0/` (ARQUITETURA, AGENTES, INTEGRACOES, SEGURANCA, OPERACAO, HOMOLOGACAO,
    ROADMAP, INVENTARIO, CONTRATOS).

## O que falta

Nenhuma das 12 fases está homologada.

### Primeiro: validar a produção (com o login do dono)
- Login, tela inicial, fila do dia e funil com os dados antigos.
- Abrir um lead, criar uma cotação, gerar o link público da proposta.
- Envio de anexo e foto (Storage), convite e recuperação de senha.
- Acompanhar a fila `jobs` por erros nas primeiras horas.

### Dá para fazer sem credencial nova
- Testar envio de formulários e server actions pelas telas, e os papéis além de proprietário.
- Auditoria de acessibilidade (teclado, contraste, leitor de tela).
- Paginar no banco `/hoje`, `/vendas` e carteira (pede view ou RPC).
- Registrar horas de operação, para medir tempo economizado.
- Métricas de completude e precisão do enriquecimento sobre uma amostra (critério da fase 3).
- Conferir se há páginas de entrada por intenção comercial no site (fase 7).
- Revalidar o catálogo real (produtos sem preço ou foto; há 460 produtos no banco).
- Backup verificável do Supabase: as migrações foram aplicadas sem um backup conferido.
- Atualizar `HOMOLOGACAO.md` (linha da fase 10 ainda diz que PCA, atas e contratos não são monitorados),
  `docs/operacao.md` e `docs/anuncios.md`, que têm trechos antigos.
- Configurar as variáveis do ambiente Preview na Vercel, de preferência com um Supabase de teste.

### Depende de chave, contrato ou dado
- IA (Anthropic ou OpenAI) no ambiente; imagem (`OPENAI_IMAGE_MODEL`, `ALLOW_LIVE_MEDIA`).
- WhatsApp Cloud API: número, aplicativo e modelos aprovados.
- Google e Meta Ads: OAuth e escopos; não há adaptador para alterar campanha publicada.
- E-mail: não existe envio no sistema (provedor, domínio, SPF, DKIM, DMARC).
- Vídeo: nenhum provedor conectado.
- Fontes reais de sinais: nenhuma coletada ainda.
- Preços, custos, prazos de fornecedor e regras comerciais da Ageu.

### Depende de decisão do dono
- Contas protegidas seguem sem bloqueio (decisão antiga), embora o prompt peça preservação.
- SLA ignora feriados.
- Proteção contra senhas vazadas está desligada no Supabase (Authentication).

## Como começar

Confira `git status`, rode `npm test`, pergunte o resultado da validação da produção e corrija o que
aparecer antes de qualquer função nova.
