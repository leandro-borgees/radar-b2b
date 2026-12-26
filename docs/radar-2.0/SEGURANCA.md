# Segurança, conformidade e riscos

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Ver também `../radar-2.1/SEGURANCA.md`.

Estado em 25/12/2026. Este documento lista os controles que o código tem, onde estão e como foram testados. Não é uma auditoria externa nem um teste de invasão. Itens sem controle ou sem teste estão marcados como tal.

## 1. Isolamento entre operações

- Toda tabela de negócio tem `workspace_id`. Nenhuma consulta de tela ou ação pode trocar a operação: ela vem de `requireContext`, resolvido no servidor a partir da sessão.
- RLS habilitada nas tabelas, com a função `private.apply_rls(tabela, leitores, escritores)` (`0001_tenancy.sql`), que cria políticas de leitura, inserção, atualização e exclusão por papel. Nas tabelas novas, as migrações 0011 a 0015 removem a política de exclusão de algumas delas (por exemplo `radar_settings`, `agent_configs`, `suppressions`, `cadence_enrollments`, `outreach_messages`, `ad_authorizations`, `partnerships`, `public_tenders`, `retention_actions`, `experiments`, `strategy_changes`). Nessas, exclusão pelo cliente com sessão não é permitida.
- Chaves compostas `(workspace_id, id)` em tabelas filhas impedem que um registro de uma operação aponte para outra.
- Testes: `tests/db.test.ts` (isolamento entre operações, 12 casos), `tests/e2e/roteiros.test.ts`, roteiro 10 (duas operações, tentativa cross-tenant recusada, 1 caso), `tests/guards.test.ts`.
- Limite: os testes de RLS rodam em PGlite com as migrações do projeto, não no PostgREST do Supabase real. Ver `HOMOLOGACAO.md`.

## 2. Papéis e autorização no servidor

- `requireContext(roles)` (`src/lib/auth.ts`) é chamado em toda página e server action. Menu escondido não é controle de acesso.
- Escritas do servidor usam `adminClient()` (service role, ignora RLS) e sempre filtram por `workspace_id` resolvido no servidor.
- `adminClient()` lança erro se for chamado no navegador (`src/lib/supabase/admin.ts`). A chave de service role fica só em variáveis do servidor.
- Papel por tela em `src/lib/roles.ts`. A gestão (`owner`, `commercial_manager`) é quem lê e altera configuração de agentes e de radar.
- Correção da auditoria de 25/12/2026 (commit `331a811`): "vendas" disparava qualquer agente pela conversa do Radar IA. Agora só `owner` e `commercial_manager` confirmam `run_agent`.

## 3. Autoria protegida no banco

- Migração `0019_guard_authorship.sql`: quando a escrita vem de um usuário autenticado (`auth.uid()` presente), o banco não aceita que a API informe quem aprovou uma peça criativa ou quem verificou um edital. Aprovação nova grava o aprovador real.
- Quando a escrita vem do servidor (sem `auth.uid()`), o gatilho não interfere.
- Teste: `tests/guards.test.ts`.

## 4. Segredos e criptografia

- Segredos ficam em variáveis de ambiente (`.env.example` lista nomes, sem valores). `.env*` está no `.gitignore` e no `.dockerignore`.
- Tokens de conexão (WhatsApp, Google, Meta) são cifrados com AES-256-GCM (`src/lib/crypto.ts`) usando `APP_ENCRYPTION_KEY` (32 bytes em base64). Os tokens ficam em `connection_secrets`.
- Perder ou trocar `APP_ENCRYPTION_KEY` deixa inúteis os tokens já gravados. A chave precisa estar guardada fora do servidor (cofre de senhas) e ser a mesma em todos os ambientes.
- Convites de equipe (`invites`) e links de proposta (`proposal_links`) são guardados como hash SHA-256 (`token_hash`).
- Proposta pública: link com validade (`expires_at`) e revogação (`revoked_at`); a decisão do cliente passa por `respond_proposal`, que confere o hash do token.
- Não há verificação automatizada de que logs estão livres de segredos. O worker grava erros truncados em 500 caracteres; a conferência é manual.

## 5. Webhooks

| Webhook | Verificação | Idempotência |
|---|---|---|
| WhatsApp (`/api/webhooks/whatsapp`) | `GET`: `hub.verify_token` contra `WHATSAPP_VERIFY_TOKEN`, 403 se não bater. `POST`: `X-Hub-Signature-256` sobre o corpo bruto com `WHATSAPP_APP_SECRET`, comparação em tempo constante. | `webhook_events` com chave única por mensagem (23505 = já processada). |
| Meta Lead Ads (`/api/webhooks/meta-leads`) | `hub.verify_token` com `META_LEADS_VERIFY_TOKEN`; assinatura com `META_APP_SECRET`. | `webhook_events`. |
| Google Ads leads (`/api/webhooks/google-leads/[connection]`) | `google_key` comparado em tempo constante com chave derivada da conexão (HMAC com `APP_ENCRYPTION_KEY`). Conexão desativada ou demo responde 404. | `webhook_events`. |
| Cron (`/api/cron`) | `Authorization: Bearer <CRON_SECRET>`, comparação por hash em tempo constante. Sem `CRON_SECRET`, recusa tudo. | Execução do `tick` tem jobs com chave de deduplicação. |

Limite de taxa: o webhook do WhatsApp não tem limite de taxa próprio no código. As rotas públicas do site (`guard` em `src/modules/site/public-request.ts`) limitam por IP, com hash do IP, janela de 600 s e tamanho máximo do corpo. Não verificado se as rotas de webhook estão protegidas por limite na borda (Vercel ou Caddy).

## 6. Rede externa (SSRF)

- Toda leitura de página externa passa por `fetchAllowed` (`src/modules/radar/collect.ts`): respeita `robots.txt`, recusa endereço privado, de loopback e de metadados, limita bytes e tempo, e não segue redirecionamento para rede interna.
- Testes: `tests/radar.test.ts` (18 casos, incluindo SSRF, robots e bloqueios) e roteiro 11 (fonte apontando para a rede interna é recusada antes de qualquer conexão).
- Limite: a verificação de DNS e de redirecionamento é a do código; não foi testada contra um resolvedor real.

## 7. Prompt injection e saída da IA

- Texto de fonte, site, formulário ou mensagem entra na IA dentro de `<dados_externos>`, com instrução explícita de que é dado (`asData`, `src/modules/ai/mask.ts`; `SYSTEM` em `src/modules/ai/tasks.ts`).
- A saída é pedida como JSON com esquema e validada com Zod. Saída fora do esquema é descartada.
- A IA não tem ferramenta de escrita direta. Ela devolve um resultado que o agente grava pelas ferramentas declaradas.
- Roteiro 11 (`tests/e2e/roteiros.test.ts`, 3 casos): no formulário, o texto vai delimitado como dado e pede humano; numa notícia, vira no máximo sinal para revisão, sem empresa, oportunidade ou envio; fonte apontando para rede interna é recusada.
- Limite: a defesa contra injeção é por instrução e validação de esquema. Não há avaliação adversarial contra um modelo real.

## 8. Travas de efeito externo

| Trava | Efeito quando desligada | Onde |
|---|---|---|
| `ALLOW_LIVE_SEND` | Mensagem fica como simulada; nada sai pela WhatsApp | `src/modules/whatsapp/send.ts`, `src/app/(app)/whatsapp` |
| `ALLOW_LIVE_ADS` | Campanha fica em simulação; nada é criado na plataforma | `src/modules/ads/publish.ts`, `executor.ts` |
| `ALLOW_LIVE_CONVERSIONS` | Conversão fica em simulação; nada é enviado a Google ou Meta | `src/modules/ads/send.ts`, `jobs.ts` |
| `ALLOW_LIVE_MEDIA` | Imagem paga não é gerada | `src/modules/studio/image.ts` |

Valor diferente de `"true"` conta como desligado. Cada trava é lida no momento da ação, não cacheada. Além da trava, qualquer ação externa que altera ou gasta dinheiro exige aprovação consumida (`consume_approval`, uso único, hash do conteúdo, validade).

Testes: roteiro 9 (aprovação de verba expirada ou alterada bloqueia execução, 3 casos), `tests/ads.test.ts` (25 casos) e `tests/ad-leads.test.ts` (16 casos). O envio simulado de conversão com a trava desligada é verificado no script `scripts/e2e-flow.ts`, que só roda contra Supabase real (ver `OPERACAO.md`), não no roteiro 6 do Vitest.

## 9. Agentes

- Agentes nascem desligados e em autonomia `suggest`. Ver `AGENTES.md`.
- Ferramentas são uma lista fechada por agente (`registry.ts`). Ferramenta fora da lista é recusada.
- Pausa geral (`automations_paused`) é conferida no banco pelo `claim_agent_task`, não só na tela.
- Limites por execução: tempo, tokens, execuções por dia e concorrência (`agent_configs`).
- A pausa geral também adia os trabalhos automáticos: sequências de WhatsApp, conversões, importação de anúncios, PNCP diário, radar de eventos, coleta de sinais, pontuação e limpeza de arquivos (`src/modules/maintenance/pause.ts`, aplicado no `tick.ts`). Ações manuais (mensagem agendada por uma pessoa, coleta ou varredura pedida na tela, reprocessamento) continuam.

## 10. Dados pessoais e LGPD

Controles existentes:

- Descadastro: palavras de opt-out no WhatsApp (`src/modules/whatsapp/eligibility.ts`, lista como "sair", "parar", "stop") e supressão por valor e canal (`suppressions`, `0012`). Supressão bloqueia cadência e mensagem avulsa no ponto de envio (roteiro 5).
- Evidência por campo de contato: URL, método, data e confiança (`contact_evidence`).
- Retenção: não há job de expurgo ou anonimização de dados pessoais no código (busca por "purge", "expurgo", "anonimiz" sem resultado). Não há prazo de retenção configurado.
- Base legal: o repositório não documenta base legal nem legítimo interesse. O prompt master exige avaliação documentada; ela não existe no repositório.
- Exclusão e correção a pedido do titular: não há fluxo implementado.
- Canais pessoais e redes sociais: o código não raspa perfis privados. Contato encontrado em site público não vira autorização de envio promocional; a elegibilidade por canal é conferida antes do envio.

## 11. Contas protegidas (decisão em aberto)

O prompt master pede preservar contas protegidas. O dono pediu para desligar o bloqueio. A migração `0008_wallet_block_off.sql` redefine `is_company_protected`: para usuário autenticado que não é membro da operação, a função devolve `null`; para membros e para chamadas do servidor (sem `auth.uid()`), devolve `false`. Na prática, o bloqueio por conta protegida não se aplica.

Não está confirmado, nesta documentação, se a 0008 já foi aplicada no Supabase. O README registra só 0001 a 0007 como aplicadas. Os dados e as chamadas (`isProtected`) foram mantidos. Para religar, restaure o corpo definido na `0002`. Esta é uma decisão do dono e precisa ser confirmada (ver `HOMOLOGACAO.md`, seção de ações externas e decisões).

## 12. Riscos conhecidos

| Risco | Situação | Mitigação atual |
|---|---|---|
| Código novo publicado em ambiente sem as migrações 0011 a 0020 | Quebra entrada de lead do site e de anúncio, envio de WhatsApp, ganho e perda, PNCP e telas de empresas | Em produção já aplicadas (26/12/2026); em outro ambiente, seguir `OPERACAO.md` |
| Push em `main` publica em produção | Deploy automático, se a Vercel estiver ligada ao GitHub | Não publicar sem autorização explícita |
| Limite de taxa de webhooks | Só no site público; webhooks sem limite próprio | Verificar na borda antes de publicar |
| Dados de produção reais | Operação em uso com dados reais | Scripts `e2e*` gravam no Supabase de `.env.local`; ver `OPERACAO.md` |
| Testes não cobrem serviço real | RLS testada em PGlite; sem PostgREST, Auth ou Storage reais | `HOMOLOGACAO.md` |
| Sem monitoramento externo | Sem alerta, métrica ou endpoint de saúde | Conferir `jobs` e `agent_runs` diariamente |

## 13. Auditoria de 25/12/2026

Achados corrigidos e incluídos neste ciclo:

1. Radar IA: qualquer papel comercial disparava agente de venda pela conversa. Corrigido: só gestão (commit `331a811`).
2. Autoria de aprovação de peça criativa e de verificação de edital podia ser forjada pela API. Corrigido: migração `0019` (commit `331a811`).

Não corrigido por decisão do dono: bloqueio de contas protegidas (seção 11).
