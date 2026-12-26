# Conformidade com o Prompt Master 3.0 (26/12/2026)

Releitura do prompt e conferência do código da `radar-3.3`. Leitura estática feita por dois agentes, sem executar
nada; a contagem é aproximada (cada item ou marcador do prompt vale uma exigência; os ACEITE ficam fora).

| Melhoria | Exigências | Atendidas | Parciais | Ausentes |
|---|---|---|---|---|
| 1 a 9 | 86 | 34 | 51 | 1 |
| 10 a 18 | 70 | 29 | 41 | 0 |
| **Total** | **156** | **63** | **92** | **1** |

## O que falta (programável, salvo indicação)
- **R3-01:** autor não exibido; SLA sem alerta; execução por fluxo grava entrada vazia; exemplos em JSON cru e fixos.
- **R3-02:** eventos e fontes novas não viram item do plano; probabilidade calibrada não usada; sem replanejamento, "resolver bloqueio" nem alerta de receita em risco.
- **R3-03:** conversões sem consentimento nem janela de atribuição; sem tratamento de 429; sem sugestão de público ou de pausa; sem rollback.
- **R3-04:** necessidades do diretor não alimentam o calendário (ausente); perfil de marca incompleto; sem guia educativo e post LinkedIn; custo de imagem.
- **R3-05:** sem objetivo, escolha de produtos e formulário configurável; publicação sem aprovação; sem aviso de privacidade; imagens não otimizadas.
- **R3-06:** perguntas sem resposta se repetem; respostas sem fonte, confiança e próximos passos; sem estado "pausado"; não atualiza o estágio.
- **R3-07:** sem origem por item, SKU, subtotal, unidade e impostos; PDF sem logo e fotos; aceite não muda estágio nem cria tarefa; e-mail não inicia follow-up.
- **R3-08:** sem local de entrega e compatibilidade entre itens; escolha só por regras, sem IA, preço como critério; sem comparação visual.
- **R3-09:** linha do tempo sem documentos e contatos; agentes não usam a memória (decisão registrada); sem política de retenção.
- **R3-10:** sem rascunho no Gmail; Agenda só leitura; pasta do Drive não recursiva; planilha não valida piso.
- **R3-11:** sem responsáveis na extração; diretor não lê reuniões.
- **R3-12:** eventos sem versão, custo e evidência; sem faturamento; sem conversão por Skill; frescor do dado não aparece.
- **R3-13:** custo sem quantidade, fornecedor e versão; sem regra por segmento, quantidade, campanha ou alçada; anúncios e sazonal não conferem margem; sem alerta de atraso.
- **R3-14:** antecedência fixa ignora a editável; sem orçamento e kits sugeridos.
- **R3-15:** imagem e vídeo não conferidos; conferência pós-execução só em anúncios; painel sem agente, taxa, custo e tempo.
- **R3-16:** sem integração oficial (externo); sem depoimento em site e relatórios para produto e marketing.
- **R3-17:** PDF só textual, sem fontes citadas, política de privacidade, score e follow-up.
- **R3-18:** processos sem volume, custo, SLA e KPI; prazo vencido não escalona; sem relatório de retorno.

## Fora das 18
- **Ciclos A, B e C** e roteiros H3-01..18 e H3-X01..10: não executados. H01..H28: não revalidados.
- **Níveis N2, N3 e N4:** nenhum comprovado. Sem staging, backup restaurado ou provedor real.
- **Migrations em produção sem backup restaurado nem staging**, contra a seção 25.A; aplicadas a pedido do dono.
- **Q22-02, 06, 07, 08 e 11:** dependem de ambiente, credenciais e amostra real.
- **Documentos:** faltam 11 dos 14 (execução, homologação, arquitetura, skills e processos, métricas, integrações,
  segurança, operação, backup, ativação, notas da versão) e o README não cita a 3.0.
- **Relatório final** da seção 29: não entregue.

Atualização: a `radar-3.4` tratou parte das lacunas de R3-03, R3-06, R3-07, R3-13 e da privacidade; a tabela acima não foi recontada.
