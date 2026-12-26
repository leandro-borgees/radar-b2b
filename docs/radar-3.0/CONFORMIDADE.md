# Conformidade com o Prompt Master 3.0 (26/12/2026, após a `radar-3.6`)

Leitura estática do código publicado, feita por dois agentes, sem executar testes. Cada item ou marcador do prompt
vale uma exigência; os ACEITE ficam fora. A contagem é aproximada, e só os totais se comparam com a anterior.

| Melhoria | Exigências | Atendidas | Parciais | Ausentes |
|---|---|---|---|---|
| 01 Skills | 9 | 6 | 3 | 0 |
| 02 Diretor | 9 | 8 | 1 | 0 |
| 03 Tráfego pago | 8 | 3 | 5 | 0 |
| 04 Marketing | 10 | 5 | 4 | 1 |
| 05 Páginas | 8 | 7 | 1 | 0 |
| 06 Atendimento | 9 | 7 | 2 | 0 |
| 07 Propostas | 12 | 10 | 2 | 0 |
| 08 Kits | 10 | 5 | 5 | 0 |
| 09 Memória | 11 | 9 | 2 | 0 |
| 10 Conectores | 8 | 4 | 4 | 0 |
| 11 Reuniões | 8 | 6 | 2 | 0 |
| 12 Funil e meta | 11 | 8 | 3 | 0 |
| 13 Margem | 7 | 4 | 3 | 0 |
| 14 Sazonal | 6 | 5 | 1 | 0 |
| 15 Fiscal | 8 | 5 | 3 | 0 |
| 16 Reputação | 7 | 6 | 1 | 0 |
| 17 Materiais | 7 | 5 | 2 | 0 |
| 18 Processos | 8 | 6 | 2 | 0 |
| **Total** | **156** | **109** | **46** | **1** |

Antes: 63 atendidas, 92 parciais, 1 ausente.

## O que ainda falta
- **R3-01:** execução por fluxo grava só a forma da entrada e saída; exemplos em JSON cru e fixos por empresa.
- **R3-02:** só itens de oportunidade acionam Skill, sempre após aprovação.
- **R3-03:** frescor das métricas; janela de atribuição; campanhas de fora não sincronizam; quota/429; sugestão de público e pausa; desfazer verba.
- **R3-04:** diretor não alimenta o calendário (ausente); marca não orienta a escrita; responsável do calendário; publicação por API (externo também); custo de imagem.
- **R3-05:** fotos sem otimização.
- **R3-06:** resposta sem fonte e confiança; data e destino corrigidos não vão à oportunidade.
- **R3-07:** origem por item e campo; impostos só como texto.
- **R3-08:** local de entrega, compatibilidade, seleção com IA, adequação/qualidade, comparação visual e kits na página.
- **R3-09:** IA só recebe memória pelas Skills (decisão registrada); retenção e marketing não a usam.
- **R3-10:** rascunho no Gmail e escrita na Agenda; importação de preço sem validar piso; fatos ligados a documentos.
- **R3-11:** transcrição depende de provedor (externo); não dá para trocar empresa/oportunidade na revisão.
- **R3-12:** versão nos eventos; etapa "Negociação" reconhecida pelo nome; experimentos sem aprovação e reversão.
- **R3-13:** custo sem fornecedor, faixa e versão; agentes não sugerem exceção; sem margem realizada.
- **R3-14:** passos sem responsável.
- **R3-15:** imagem e vídeo sem revisão; pós-execução só em anúncios; achados não atribuídos a agente.
- **R3-16:** sem integração oficial de avaliações.
- **R3-17:** PDF só texto; visitas contam robôs.
- **R3-18:** volume e custo vazios no catálogo; sem retorno consolidado.

## Fora das 18
- **Ciclos A, B e C** e roteiros H3-01..18 e H3-X01..10: não executados. H01..H28: não revalidados.
- **Níveis N2, N3 e N4:** nenhum comprovado. Sem staging, backup restaurado ou provedor real.
- **Migrations em produção sem backup restaurado nem staging**, contra a seção 25.A; aplicadas a pedido do dono.
- **Q22-02, 06, 07, 08 e 11:** dependem de ambiente, credenciais e amostra real.
- **Documentos:** faltam 11 dos 14 e o README não cita a 3.0.
- **Relatório final** da seção 29: não entregue.
