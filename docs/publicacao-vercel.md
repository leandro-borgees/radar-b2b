# Publicação na Vercel

## Antes
- Plano: o agendamento a cada minuto (`vercel.json`) exige o plano Pro. No Hobby o intervalo mínimo é de um dia e a publicação falha com essa expressão. Confirme também nos termos da Vercel se o Hobby permite uso comercial.
- **Envios acima de 4,5 MB falham na Vercel.** Hoje o app aceita artes e anexos de até 25 MB. Ajustar antes de usar com arquivos grandes.

## Passos
1. Importar o repositório do GitHub na Vercel.
2. Cadastrar as variáveis de `.env.example` nas configurações do projeto. Manter `APP_ENCRYPTION_KEY` igual à local. `ALLOW_LIVE_*` continuam `false`.
3. `NEXT_PUBLIC_APP_URL` = `https://<seu-dominio>`. Gerar um `CRON_SECRET` novo.
4. Ligar o domínio comprado ao projeto e seguir as instruções de DNS da Vercel.
5. No Supabase, Authentication > URL Configuration: "Site URL" = o domínio; adicionar `https://<seu-dominio>/convite/*/confirmar`.
6. Configurar um SMTP próprio no Supabase para os e-mails de confirmação da equipe.
7. Atualizar as URLs de retorno e de webhook nas contas Meta e Google, quando forem conectadas.

## Conferir depois
- Entrar, abrir o site público de cotação e enviar um pedido de teste.
- Nos logs da Vercel, `/api/cron` deve responder 200.

`npm run worker` não precisa rodar quando o cron da Vercel estiver ativo.
