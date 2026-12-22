# Publicação na Vercel

## Antes
- Plano: o agendamento a cada minuto (`vercel.json`) exige o plano Pro. No Hobby o intervalo mínimo é de um dia e a publicação falha com essa expressão. Confirme também nos termos da Vercel se o Hobby permite uso comercial.
- **Arquivos grandes:** a Vercel recusa corpos acima de 4,5 MB. Artes, anexos do funil e anexo do formulário público (até 25, 25 e 8 MB) vão direto do navegador ao Supabase Storage por URL assinada, sem passar pela Vercel. Fotos do catálogo, logo, anexos de WhatsApp e planilhas passam pelo servidor e ficam limitados a 4 MB.

## Passos
1. Importar o repositório do GitHub na Vercel.
2. Cadastrar as variáveis de `.env.example` nas configurações do projeto. Manter `APP_ENCRYPTION_KEY` igual à local. `ALLOW_LIVE_*` continuam `false`.
3. `NEXT_PUBLIC_APP_URL` = `https://<seu-dominio>`. Gerar um `CRON_SECRET` novo.
4. Ligar o domínio comprado ao projeto e seguir as instruções de DNS da Vercel.
5. No Supabase, Authentication > URL Configuration: "Site URL" = o domínio; adicionar `https://<seu-dominio>/convite/*/confirmar` e `https://<seu-dominio>/senha/confirmar`.
6. Configurar um SMTP próprio no Supabase para os e-mails de confirmação da equipe.
7. Atualizar as URLs de retorno e de webhook nas contas Meta e Google, quando forem conectadas.

## Conferir depois
- Entrar, abrir o site público de cotação e enviar um pedido de teste.
- Nos logs da Vercel, `/api/cron` deve responder 200.

`npm run worker` não precisa rodar quando o cron da Vercel estiver ativo.
