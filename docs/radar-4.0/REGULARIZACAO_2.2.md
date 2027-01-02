# Regularização 2.2 — Q22, 69 requisitos e H01–H28

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

## Q22
| Bloco | Estado | Nesta iniciativa | Falta |
|---|---|---|---|
| Q22-01 emergência | código feito | sem a tabela de emergência, nenhum efeito externo sai; job com efeito espera sem gastar tentativa | exercitar em staging |
| Q22-02 staging/storage | **BLOQUEADO EXTERNO** | produção conferida só por leitura | staging; restauração de backup fora do escopo (decisão do dono) |
| Q22-03 worker/monitor | PARCIAL | concorrência no processo (`WORKER_CONCURRENCY`, padrão 3, máx. 8); mesmo workspace+canal em série | medir (NÃO TESTADO); concorrência multiworker real; agregação de logs e correlation ID (código); `monitor.yml` falha com `degraded` relevante (não rodado no GitHub); teste de alerta |
| Q22-04 verba | código da 3.x | — | N2/N3 |
| Q22-05 segurança/privacidade | PARCIAL | advisors revisados ([SEGURANCA](SEGURANCA_PRIVACIDADE.md)) | prévia da anonimização e rotação do token do webchat feitas (só N1); Auth/SMTP/senha vazada (dono) |
| Q22-06 provedores | **BLOQUEADO EXTERNO** | — | contas; resultado do teste de provedor é gravado (só N1) |
| Q22-07 amostra 30–50 | **BLOQUEADO EXTERNO** | — | amostra autorizada |
| Q22-08 ciclo comercial | **BLOQUEADO EXTERNO** | — | provedores e staging |
| Q22-09 métricas | PARCIAL | — | envio e resposta reais |
| Q22-10 aprendizado | PARCIAL | — | avaliação com modelo real; `signal_read`, `site_profile`, `competitor_extract` sem orientação editável (código) |
| Q22-11 E2E/escala | PARCIAL | verificador de telas sem violação após a onda 1; a violação de H1 da conversa de WhatsApp não apareceu nessa execução, correção não identificada no diff | E2E real, volume, leitor de tela |
| Q22-12 reconciliação | **INCOMPLETO** | este documento | 69 itens um a um; subrequisitos 3.0 |

## 69 requisitos
**Não recontados.** A última contagem (50 S / 14 P / 5 N de código; 0 staging; 0 real) é da [matriz 3.0](../radar-3.0/MATRIZ_FUNCIONAL.md), anterior às 3.1–3.7. Linhas que mudaram nesta iniciativa (sem novo total):

| ID | Mudança |
|---|---|
| R13.1 | retorno de processos consolidado (`processes/returns`) |
| R13.3 | experimento exige aprovação e permite reversão (0061) |
| R14.7 | segue P: sem agregação de logs |
| R14.9 | concorrência no worker, sem medição |
| R07.3 | emergência fecha na dúvida |

## H01–H28
Nenhum executado nesta iniciativa: todos **BLOQUEADO EXTERNO** (falta staging, conta, amostra ou autorização; ver a coluna de bloqueio na 2.2). O "SIMULADO" da [HOMOLOGACAO 2.2](../radar-2.2/HOMOLOGACAO.md) é apenas teste local (N1). Gate de produção: **não liberado** (sem staging).
