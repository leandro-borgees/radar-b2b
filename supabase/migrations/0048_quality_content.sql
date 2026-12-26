-- R3-15: o fiscal também registra anúncios, peças e materiais conferidos antes de publicar.
-- Só amplia os canais aceitos. Sem ela as regras continuam bloqueando; só não há registro desses itens.
alter table public.quality_findings drop constraint quality_findings_channel_check;
alter table public.quality_findings add constraint quality_findings_channel_check
  check (channel in ('whatsapp','email','webchat','ad','piece','material'));
