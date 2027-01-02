# Checkpoint — rodada intensiva de prospecção LinkedIn (pedido do dono, 02/01/2027)

Checkpoint persistente (committed, não é arquivo de sessão): a próxima
execução deve ler este arquivo antes de rodar qualquer consulta nova, para
não repetir o que já foi tentado. Atualizar a cada lote de consultas, nunca
só no fim.

## Consultas planejadas (40, por categoria — distribuição do pedido do dono)

Status: `feito` (tentada, com ou sem achado) | `pendente` (ainda não tentada).
Tentada é o que importa — "sem achado" também conta como concluída, não
como pendência.

### Inaugurações e expansão (7)

1. `"estamos chegando em"` — **feito** (02/01/2027) — sem achado acionável (só balanços pessoais de fim de ano).
2. `"próximas inaugurações"` — pendente
3. `"nova loja em breve"` — pendente
4. `"novas unidades previstas"` — pendente
5. `"plano de expansão"` — **feito** (02/01/2027) — achou Grupo Vila Porto (expansão real, galpão em Vila Velha, planos para MG/PE).
6. `"inauguração da nova unidade"` — pendente
7. `"em breve nova loja"` — pendente

### Compradores históricos e recorrentes (6)

8. `"presenteamos nossos colaboradores"` — **feito** (02/01/2027) — recuperou evidência da Pontosat Internet + achou Nextop e Femath Auto Peças.
9. `"distribuímos brindes"` — **feito** (02/01/2027) — achou Panini (ativação CCXP) e CHZN (campanha Novembro Azul).
10. `"presentes para nossos clientes"` — pendente
11. `"kits para colaboradores"` — **feito** (02/01/2027) — sem achado acionável (só fornecedores LATAM se anunciando e uma vaga de emprego).
12. `"entregamos kits personalizados"` — pendente
13. `"brindamos nossos parceiros"` — pendente

### Onboarding (4)

14. `"kit de boas-vindas"` — **feito** (02/01/2027) — achou Eletromidia e Skystone Brasil.
15. `"kit de integração"` — **feito** (02/01/2027) — achou Hospital Alemão Oswaldo Cruz (HAOC) e SESI Ceará.
16. `"welcome kit"` — **feito** (02/01/2027) — sem achado acionável (resultados quase todos de empresas indianas/internacionais, fora do escopo).
17. `"kits para novos colaboradores"` — pendente

### Feiras e congressos (4)

18. `"nosso estande"` — **feito** (rodada anterior) — achou Brazzo.
19. `"estaremos expondo"` — **feito** (02/01/2027) — achou ONIX Tecnologia do Brasil e Soundy Brasil Radiocomunicação.
20. `"presença confirmada"` — pendente
21. `"próxima feira"` — pendente

### Franquias (3)

22. `"nova franquia"` — pendente
23. `"unidade franqueada"` — pendente
24. `"expansão por franquia"` — pendente

### Demanda explícita de brindes (3)

25. `"fornecedor de brindes"` — **feito** (02/01/2027) — sem achado acionável (só fornecedores/concorrentes de brindes se anunciando, nenhum comprador).
26. `"cotação de kits"` — pendente
27. `"orçamento de brindes"` — pendente

### Kits corporativos (2)

28. `"kit corporativo"` — pendente
29. `"kits personalizados para empresas"` — pendente

### RH e endomarketing (2)

30. `"ação de endomarketing"` — pendente
31. `"campanha de reconhecimento"` — pendente

### Agências de eventos (2)

32. `"agência de eventos parceira"` — pendente
33. `"produção de evento corporativo"` — pendente

### Campanhas comemorativas (2)

34. `"campanha de aniversário de empresa"` — pendente
35. `"celebramos mais um ano"` — pendente

### Convenções comerciais (2)

36. `"convenção de vendas" "2027"` — **feito** (rodada anterior) — 3 posts vistos, nenhuma empresa compradora identificável.
37. `"convenção anual"` — pendente

### Embalagens personalizadas (1)

38. `"embalagens personalizadas"` — pendente

### Marketing e lançamentos (1)

39. `"lançamento de produto"` — pendente

### Premiações e relacionamento (1)

40. `"programa de premiação"` — pendente

## Resumo numérico (atualizar a cada lote)

- Planejadas: 40
- Realizadas: 12 (itens 1, 5, 8, 9, 11, 14, 15, 16, 18, 19, 25, 36)
- Restantes: 28
- Empresas identificadas nesta fase (12): Brazzo, Eletromidia, Skystone
  Brasil, Nextop, Femath Auto Peças, Hospital Alemão Oswaldo Cruz, SESI
  Ceará, Panini, Complexo Hospitalar Zona Norte (CHZN), Grupo Vila Porto,
  ONIX Tecnologia do Brasil, Soundy Brasil Radiocomunicação (+ recuperação
  da Pontosat Internet, já conhecida)
- Evidências pendentes (total acumulado, todas as rodadas): 19
  (TATÁ Sushi, Tinbol Tintas, Âncora Consórcios, Oxigenar, Vivisol Brasil,
  Psyqué, Pontosat Internet [evidência recuperada, falta URL], Brazzo,
  Eletromidia, Skystone Brasil, Nextop, Femath Auto Peças, Hospital Alemão
  Oswaldo Cruz, SESI Ceará, Panini, CHZN, Grupo Vila Porto, ONIX Tecnologia
  do Brasil, Soundy Brasil Radiocomunicação)
- Evidências verificadas/recuperadas (texto original confirmado): 1 (Pontosat Internet)
- Leads importados (aceitos como sinal pronto, com URL): 0
- Custo de IA acumulado nesta fase: R$0 (nenhuma chamada de IA — só busca manual + SQL)

## Como retomar

1. Ler a tabela acima; pular toda consulta já marcada `feito`.
2. Continuar pela ordem das categorias, priorizando as que já se mostraram
   produtivas nesta sessão (onboarding, recorrentes/endomarketing, feiras,
   expansão) antes das demais.
3. Para cada achado real: registrar via `recordPendingEvidence` (ver
   `.claude/agents/linkedin-prospeccao.md`) como `evidence_pending`, nunca
   inventar URL nem tratar comprador histórico como demanda aberta.
4. Ao terminar a sessão (por limite de tempo, cota ou pedido do dono),
   atualizar esta tabela e o resumo numérico antes de parar.
