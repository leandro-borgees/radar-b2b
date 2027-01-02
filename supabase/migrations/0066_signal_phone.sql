-- 0066: telefone digitado na ficha do sinal, só para montar o link do WhatsApp.
-- Aditiva. Sem ela a tela de sinais funciona igual, sem o campo de telefone nem o botão.
-- Reversão: alter table public.signals drop column phone.
alter table public.signals add column phone text check (phone ~ '^[0-9]{12,15}$');
