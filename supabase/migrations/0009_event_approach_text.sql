-- Mensagem de abordagem por feira. Nulo usa o texto padrão do sistema.
alter table public.events add column approach_text text check (char_length(approach_text) <= 1000);
