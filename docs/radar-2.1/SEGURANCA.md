# Segurança — Radar 2.1

Complementa `docs/radar-2.0/SEGURANCA.md`. Verificado só por código e testes locais.

## Controles
- RLS por operação; matriz de papéis em `tests/rls-matrix.test.ts`. `research_runs` (0021) não permite alterar nem apagar pela API.
- Efeitos externos desligados por padrão: `ALLOW_LIVE_SEND`, `_ADS`, `_CONVERSIONS`, `_MEDIA`; e-mail e resposta automática também por operação; agentes nascem desligados.
- Mudança de anúncio: autorização vigente, aprovação consumida, leitura remota antes e conferência depois.
- IA: teto mensal e diário com reserva; sem fallback acima de Sonnet; conteúdo externo tratado como dado; achado sem fonte devolvida pela busca não entra (parceiros).
- Pausa geral adia os trabalhos automáticos.
- `/api/cron` exige `CRON_SECRET`; `/api/health` público devolve só o estado. Webhooks validam assinatura ou token; descadastro usa token HMAC.
- LGPD (só proprietário): exportar, corrigir, anonimizar, mantendo a supressão; retenção lista candidatos, não apaga.

## Riscos residuais
- Backup e restauração não verificados; a 0021 foi aplicada sem backup verificado.
- Sem ambiente de teste separado (Preview sem variáveis).
- Anonimização não cobre anexos, webhooks brutos, resultados de agentes, conversas do assistente, rascunhos de reativação, textos de auditoria, backups nem provedores.
- Limite diário de e-mail não é atômico (pode passar 1).
- Sem a tabela `research_runs` não há cota diária de pesquisa (produção já a tem; vale para outros ambientes).
- Bloqueio de carteira protegida foi desligado por decisão do dono (migração 0008); a política não é configurável.
- Proteção contra senhas vazadas, drift de schema, redirects e Storage em produção não conferidos.
- Sem agregação de logs nem alerta externo.

## Recuperação
Não há migrações de desfazer. Código: voltar ao deploy anterior. A 0021 é só aditiva; o código antigo a ignora, então não a remova. Dados: restaurar em projeto separado e comparar. RPO/RTO **não definidos** até conferir o plano.
