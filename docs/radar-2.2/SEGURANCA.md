# Segurança — Radar 2.2

Complementa [2.1](../radar-2.1/SEGURANCA.md) e [2.0](../radar-2.0/SEGURANCA.md). Verificado só por código e testes locais; sem revisão independente registrada.

## Ameaças e controles novos
| Ameaça | Controle |
|---|---|
| Gasto de pesquisa em corrida ou sem registro | reserva atômica diária e mensal; bloqueio sem `research_runs` |
| Passar o teto de e-mail ou WhatsApp em concorrência | vaga reservada antes de chamar o provedor; envio incerto não é repetido |
| Fonte maliciosa ou inventada | só URL devolvida pela busca; `checkUrl`, robots, nasce desligada e exige aprovação |
| Abuso do webchat | desligado por padrão; limites por IP, sessão e operação; token guardado só como hash; isolamento por operação |
| Visitante se passar por cliente | a resposta não traz dados do cadastro; identificação não concede permissão de WhatsApp |
| Proposta errada ou duplicada | revalida versão, preço, margem, aprovação e elegibilidade; idempotente por versão |
| Alerta vazando dados | só contagens e links; destinatários configurados pela operação |
| Gasto de anúncio acima do plano | teto mensal por autorização, com projeção conservadora |
| Download de vídeo hostil | `checkUrl`, sem redirecionamento, limite de 25 MB, conferência de MP4 |
| Expurgo indevido | desligado; prévia, aprovação do proprietário, só a lista aprovada, auditoria |

## Riscos residuais
- **Pausa geral não segura tudo:** WhatsApp agendado à mão sai durante a pausa (decisão pendente do dono). Também continuam outros pedidos manuais (busca de contatos, imagem, coleta manual) e os alertas ao operador.
- Backup nunca verificado; sem Preview/staging; 0021 aplicada sem backup.
- `ALLOW_LIVE_SEND` libera de uma vez e-mail, WhatsApp e alertas: não há trava por canal no ambiente (há modo por operação).
- Webchat: conversa é acessível a quem tiver o token da sessão; o limite por IP usa `x-forwarded-for`, confiável só em hospedagem que o sobrescreve (não conferido na hospedagem atual); atrás de outro proxy, rever `clientIp`.
- Anonimização e expurgo não alcançam backups, provedores, conteúdo de artes e arquivos anexados (salvo remoção marcada), apelidos não informados, nem primeiro nome ou apelido fora do que está ligado ao titular. Decisão com nome que não confere com o dele é mantida.
- Carteira protegida: desligada por padrão; só o proprietário liga, por operação (exige a migração 0028, ainda não aplicada).
- Proteção contra senha vazada, redirects, Storage, drift de schema e RLS em produção não conferidos.
- Sem agregação de logs nem monitor externo: um worker parado não avisa sozinho (o alerta só sai quando volta a rodar).
- CI nunca rodou no GitHub.

## Decisões
Segredos só no painel; sem Opus; efeitos externos desligados por padrão; migrações só a pedido.
