# Segurança e privacidade

Complementa [SEGURANCA 2.2](../radar-2.2/SEGURANCA.md). Verificação por código, testes locais, duas revisões somente leitura e leitura do Supabase de produção. Sem teste em RLS/Auth/Storage reais.

| Ameaça | Controle |
|---|---|
| Efeito externo com parada desconhecida | sem a tabela de emergência, bloqueia |
| Publicação/resposta duplicada | índice único por publicação/resposta; incerto não é reenviado |
| Troca de conteúdo ou destino após aprovar | hash de conteúdo, mídia e destino; revogação na execução |
| Envio por e-mail via escopo amplo | `gmail.compose` permite enviar; **o bloqueio é do produto**, não do Google; conexão de escrita separada |
| Dado pessoal em registro de Skill / achado | higienização; achados guardam só identificadores |
| Mídia imprópria | revisão humana presa ao SHA-256 do arquivo |
| Escrita direta no banco | `social_deliveries`, `google_writes` e espelho de campanhas: leitura por papel, escrita só do servidor |
| Experimento sem aprovação | gatilho no banco (0061) |
| Dados em `google_writes` (destinatário, assunto, corpo) | exportação e anonimização do titular os alcançam, desconectar apaga e o expurgo por prazo limpa o conteúdo (categoria própria, desligada até o dono definir o prazo) |

## Advisors de produção (leitura, 26/12/2026)
| Achado | Conclusão |
|---|---|
| `decide_approval`, `revoke_approvals`, `is_company_protected` são `SECURITY DEFINER` chamáveis por usuário logado | cada uma confere papel/vínculo por dentro; sem mudança |
| Proteção contra senha vazada desligada | ação do dono |
| Tabelas com RLS sem política | intencional: só servidor |

As funções novas das migrations 0060–0063 não passaram por advisors (não aplicadas).

## Riscos residuais
Backup nunca restaurado e sem staging; sem agregação de logs; `degraded` não falha o monitor; token de webchat sem rotação; anonimização sem prévia e sem alcançar backups/provedores (rascunhos e eventos já criados no Google permanecem lá); escopo `business.manage` é amplo; decisões pendentes em [ATIVACAO](ATIVACAO.md).
