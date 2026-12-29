# Skills e processos

> **Atualização de 28/12/2026 (simplificação):** nesta branch saíram módulos inteiros (diretor, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros, reativação) e anúncios ficaram só com conexão, leitura de métricas e funil. Linhas que citam esses módulos, telas ou flags são registro do estado da 3.8 e não refletem o código atual. Motivo e escopo: [design](../superpowers/specs/2026-12-28-simplificacao-radar-design.md); estado e pendências: [CONTINUACAO](CONTINUACAO.md).

Catálogos (fonte única, não duplicada aqui): `src/modules/skills/catalog.ts` e `src/modules/processes/catalog.ts`. Telas: `/skills`, `/processos`.

| Aspecto | Skills | Processos |
|---|---|---|
| Autonomia | OFF, sugestão, aprovação, limitado conforme a política publicada | etapas respeitam pausa, quota, fiscal e aprovação |
| Gatilhos | fluxos (atendimento, proposta, estúdio, diretor) | manual, agenda, evento |
| Versão | publicar, suspender, voltar versão | instalar ou completar sem sobrescrever |
| Registro | entrada/saída higienizadas: opções e sim/não ficam; resto vira a forma, salvo campo "registrar" (mascarado, 500 caracteres) | execuções, intervenções, falhas, custo de IA |
| Custo | cota de IA e custo por execução quando o preço é conhecido | custo IA em US$; tempo poupado "medido" ou "estimado" (0062), nunca somado a receita |
| Exemplos e testes | formulário de exemplos positivos/negativos | execução de teste sem efeito |
| Erros | falha grava erro resumido | falha da etapa falha o processo |

## Catálogo de Skills
| Slug | Agente | Função |
|---|---|---|
| `qualificar-empresa` | research | Dizer se a empresa parece cliente de brindes corporativos, com o que se sabe e o que falta. |
| `identificar-decisor` | enrichment | Apontar qual contato já registrado pode ser abordado e qual papel procurar. |
| `analisar-oportunidade` | prospecting | Comparar a oportunidade com o perfil de cliente ideal e recomendar o próximo passo. |
| `abordagem-personalizada` | prospecting | Redigir o primeiro contato com base num motivo verificável. |
| `qualificar-inbound` | attendance | Organizar o que o cliente pediu e perguntar só o que falta para cotar. |
| `cotacao-verificavel` | attendance | Montar a explicação de uma cotação usando apenas os valores calculados pelo sistema. |
| `objecoes-e-handoff` | attendance | Responder objeções com a base de conhecimento e saber quando passar adiante. |
| `follow-up-proposta` | prospecting | Retomar uma proposta enviada sem insistir com quem recusou. |
| `recompra-reativacao` | retention | Sugerir quando e por que voltar a falar com quem já comprou. |
| `analise-campanha` | traffic | Ler os números de uma campanha e recomendar sem alterar nada. |
| `proposta-e-revisao` | prospecting | Redigir a proposta e revisar antes de uma pessoa enviar. |
| `briefing-diretor` | director | Resumir o dia e propor prioridades a partir dos indicadores. |
| `calendario-marketing` | market | Propor pautas para datas e eventos registrados. |
| `recomendar-kits` | creative | Montar kits só com produtos do catálogo. |
| `analise-funil` | analyst | Apontar onde o funil trava, dizendo o tamanho da amostra. |
| `reuniao-para-tarefas` | director | Transformar anotações de reunião em tarefas sugeridas. |
| `reputacao` | market | Classificar uma avaliação e sugerir resposta para uma pessoa publicar. |
| `texto-de-material` | creative | Orientar a redação de textos do Estúdio sem afirmar o que não está cadastrado. |
| `auditoria-qualidade` | quality | Revisar um texto ou registro antes do uso. |

## Catálogo de processos
| Slug | Gatilho (hora no fuso da operação) | Skill usada |
|---|---|---|
| `ciclo-radar` | diário 07:00 | — |
| `qualidade` | diário 07:30 | — |
| `relatorio-diario` | diário 08:00 | — |
| `leitura-diaria` | diário 08:15 | `briefing-diretor` |
| `follow-up` | diário 08:30 | — |
| `relatorio-semanal` | segunda 09:00 | — |
| `leitura-funil` | segunda 09:15 | `analise-funil` |
| `reativacao` | segunda 09:30 | — |
| `lead-recebido` | evento `lead.novo` | — |
| `qualificacao`, `cotacao-proposta`, `campanha`, `marketing`, `reuniao`, `margem`, `campanha-sazonal`, `alertas` | manual | — |

Todos entram desligados.

Limites: o diretor não inicia processos sozinho; agentes recebem memória só por Skills. Nenhum catálogo foi exercitado em staging (H38-01/18: NÃO TESTADO).
