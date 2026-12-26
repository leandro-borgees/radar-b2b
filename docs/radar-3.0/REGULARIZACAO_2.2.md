# Regularização da 2.2 (primeira onda do Radar 3.0) — 26/12/2026

Branch local `radar-3.0`, base `main` 8e7bec6. Linha de base: 801 testes ok, 2 pulados, 1 pendente.
Depois das mudanças (antes destes documentos): 999 ok, 2 pulados, 1 pendente; typecheck, lint e build ok
(o build local precisa de variáveis de exemplo, como no CI). Nada publicado, nada aplicado no Supabase.

| Item | Situação | O que foi feito | O que falta |
|---|---|---|---|
| Q22-01 pausa de emergência | Código feito | Por canal, conferida antes de cada efeito, retomada controlada (0026) | Publicação de campanha, webhook e a tela não testados no navegador |
| Q22-02 backup, staging, 0025 | Bloqueado externo | Conferido por leitura: 0025 **está aplicada** em produção; 93 tabelas, todas com RLS | Segundo Supabase (pode ter custo), backup restaurado, teste de MP4 |
| Q22-03 observabilidade | Parcial | Monitor externo em `.github/workflows/monitor.yml` (só age depois de entrar em `main`) | Agregação de logs, concorrência do worker, teste de alerta real |
| Q22-04 verba de Ads | Código feito | Corrida reproduzida (4 testes falhando) e corrigida com reserva única por conta (0027) | Campanha de teste real; reconciliação sem tela |
| Q22-05 privacidade | Código feito em parte | Decisões e derivados, carteira configurável desligada por padrão (0028) | Prévia da anonimização, rotação do token do webchat, SMTP e senha vazada no Supabase |
| Q22-06 provedores | Bloqueado externo | — | Credenciais e contas de teste |
| Q22-07 amostra 30–50 | Bloqueado externo | — | Amostra real e conferência manual |
| Q22-08 ciclo comercial real | Bloqueado externo | — | Depende de provedores e staging |
| Q22-09 comunicação e métricas | Parcial | Recorte por canal do primeiro contato | Envio e resposta reais |
| Q22-10 aprendizado | Código feito em parte | Recortes e versões das orientações de IA | Avaliação com modelo real; `signal_read`, `site_profile`, `competitor_extract` sem orientação |
| Q22-11 E2E e escala | Bloqueado externo | — | Preview e Supabase de teste; verificador de tela não rodado nesta sessão |
| Q22-12 reconciliação | **Incompleto** | Este registro | Recontar os 69 requisitos um a um; H01–H28; revisão cruzada independente |

Advisors de segurança do Supabase (leitura): proteção contra senha vazada desligada; 3 funções
`SECURITY DEFINER` chamáveis por usuário logado (conferir se é intencional).

## Gate
- **Desenvolvimento:** liberado com bloqueios externos isolados. Ressalva: falta a revisão cruzada.
- **Produção:** **não liberado.** Sem backup restaurado nem staging.
