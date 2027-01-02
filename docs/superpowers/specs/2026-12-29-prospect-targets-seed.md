# Seed de `prospect_targets` — Prioridade A

Registro dos alvos CNAE+UF+cidade cadastrados em produção (workspace "Ageu Brindes") pra captação automática, cobrindo a Prioridade A do documento "Estratégia nacional de prospecção B2B — Brindes personalizados". Aplicado via SQL direto (não é migração — é dado de configuração, não schema), cruzado com as 23 cidades da seção 4 do documento.

| Segmento | CNAE | Descrição | Fonte |
|---|---|---|---|
| Eventos e brindes corporativos | 7319-0/02 | Promoção de vendas | confirmado |
| Eventos e brindes corporativos | 8230-0/01 | Serviços de organização de feiras, congressos, exposições e festas | confirmado |
| Tecnologia | 6201-5/01 | Desenvolvimento de programas de computador sob encomenda | confirmado |
| Tecnologia | 6202-3/00 | Desenvolvimento e licenciamento de programas de computador customizáveis | confirmado |
| Construtoras | 4120-4/00 | Construção de edifícios | confirmado |
| Indústrias | 2511-0/00 | Fabricação de estruturas metálicas (metalurgia) | confirmado |
| Indústrias | 1091-1/01 | Fabricação de produtos de panificação industrial (alimentos) | confirmado |
| Indústrias | 1412-6/01 | Confecção de peças do vestuário, exceto roupas íntimas (têxtil) | **corrigido 29/12/2026** — o código usado antes, 1411-8/01, é "confecção de roupas íntimas", não vestuário em geral |
| Redes de franquias | 4713-0/01 | Lojas de departamentos ou magazines — aproximação de comércio varejista genérico, não um CNAE de franquia (franquia é modelo de negócio, não atividade econômica) | aproximação, por decisão do dono |

Indústrias e Redes de franquias são recortes, não cobertura exaustiva dos segmentos — ver `docs/superpowers/specs/2026-12-29-captacao-automatica-leads-design.md`.
