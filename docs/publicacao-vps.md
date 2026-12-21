# Publicação em VPS (Docker + Caddy)

Serve para qualquer provedor com Ubuntu. O app, o worker e o HTTPS rodam em contêineres.

## Preparar o servidor (uma vez)
1. Atualizar o sistema e instalar Docker e Git.
2. Firewall: liberar só as portas 22, 80 e 443.
3. Criar um usuário próprio (sem uso do root) e acesso por chave SSH, desligando senha.
4. Apontar o domínio (registro A) para o IP do servidor.

## Instalar
1. `git clone` do repositório e `cd radar-b2b/deploy`.
2. `cp .env.example .env` e preencher. `APP_ENCRYPTION_KEY` deve ser a mesma usada até agora, senão os tokens gravados não abrem.
3. `docker compose up -d --build`. O primeiro build demora e usa bastante memória.
4. Conferir `docker compose ps` e `docker compose logs -f worker`.

## Atualizar
`git pull && docker compose up -d --build` (rápido, mas o build usa memória; fazer fora do horário de pico quando houver outros sistemas no mesmo servidor).

## Supabase
Authentication > URL Configuration: "Site URL" = o domínio, e adicionar `https://<dominio>/convite/*/confirmar`. Configurar SMTP próprio para os e-mails de confirmação.

## Backup e segurança
- O banco fica no Supabase; o servidor guarda só o `.env` e os contêineres. Guarde o `.env` em um cofre de senhas.
- Com vários sistemas no mesmo servidor, use uma pasta, um `.env` e uma rede de contêineres separados para cada um.

`/api/cron` e `vercel.json` só valem na Vercel e são ignorados aqui.
