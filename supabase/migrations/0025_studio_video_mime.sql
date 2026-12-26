-- 0025: o estúdio guarda vídeo MP4 no bucket privado. Aditiva: não muda o limite de 25 MB,
-- as políticas de acesso nem torna nada público. NÃO APLICADA: aguarda pedido do dono.
update storage.buckets set allowed_mime_types = array_append(allowed_mime_types, 'video/mp4')
where id = 'private-files' and allowed_mime_types is not null and not ('video/mp4' = any (allowed_mime_types));
