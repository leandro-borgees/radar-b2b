# Análise completa do Radar B2B: prospecção de leads para brindes personalizados

## Seu papel

Atue como um time formado por: estrategista de vendas B2B, gestor de agência de marketing de performance, especialista em brindes corporativos e promocionais no Brasil, e arquiteto de software. Seja crítico e específico. Não elogie por elogiar: quero saber o que falta, o que está errado e o que não vale a pena.

## Repositório

https://github.com/leandro-borgees/radar-b2b

O repositório é privado. Se você não conseguir abrir, **diga isso no começo** e não finja ter lido o código. Nesse caso, analise só com base neste documento e marque o que depende de ver o código.

Arquivos para começar: `README.md`, a pasta `docs/`, `src/modules/`, `src/app/(app)/` e `supabase/migrations/`.

## Objetivo

Um sistema que garanta um fluxo constante de clientes para empresas de brindes personalizados. A primeira operação é a **Ageu Brindes** (https://ageubrindes.com.br), em Barueri/SP. O sistema deve atender outras empresas no futuro.

- **Região:** todo o município de São Paulo, com prioridade para a zona leste, sem descartar as demais zonas e a Grande São Paulo.
- **Usuários:** hoje, uma pessoa só. Ou seja, o tempo de operação é o recurso mais escasso.
- **Público:** empresas que vão expor em feiras, fazer festas, aniversários, inaugurações, lançamentos ou campanhas, e órgãos que compram brindes.

## Tecnologia

Next.js 16, React 19, TypeScript, Supabase (Postgres com RLS, autenticação e arquivos), fila de tarefas no próprio Postgres com cron a cada minuto, hospedagem na Vercel. IA: Claude (Anthropic) ou OpenAI, com limite mensal de uso e regras simples como alternativa. Multiempresa, com papéis de usuário.

## O que já está publicado

**Prospecção**
- Radar de feiras: coleta semanal de expositores (Eletrolar Show 2027 e Show Safra Mato Grosso 2027), com 253 empresas no funil.
- Busca de empresas por atividade (CNAE) e local nos dados abertos do CNPJ, com filtro por zona de São Paulo.
- Busca de e-mail e telefone no site de cada empresa (cerca de 98 contatos; alguns saíram errados e foram limpos à mão).
- Importação de carteira de clientes.
- Tela "Sinais": registro manual de indícios de compra (festa, inauguração, lançamento, campanha, compra pública, feira, lead de anúncio), que ao serem aceitos viram oportunidade no funil.

**Vendas e operação**
- Fila de contato com mensagem de abordagem por feira, para copiar ou abrir no WhatsApp e no e-mail. Não há envio automático.
- Funil, cotações e propostas com link, aprovação de arte, produção, financeiro, reativação e relatórios.
- Catálogo (460 produtos da Ageu Brindes importados, sem preço e sem foto), site e páginas de orçamento.
- WhatsApp pela API oficial e integrações com Google Ads e Meta Ads existem no código, mas sem contas conectadas e sem envio real ligado.

## Em construção agora (ainda não está no repositório)

- IA lê um link ou texto e preenche um sinal.
- Coleta automática de compras de brindes no PNCP (Portal Nacional de Contratações Públicas).
- Busca em linguagem comum na web, com IA.
- Recebimento dos formulários de lead do Google Ads e da Meta.
- IA lê o site da empresa atendida para entender o que ela vende e para quem.

## O que ainda não temos ou não está ligado

- Nenhuma campanha de anúncio no ar e nenhuma verba definida.
- Nenhum envio de e-mail ou WhatsApp em escala; sem domínio e e-mail próprios no sistema.
- Sem preços no catálogo.
- Sem cadência de acompanhamento em uso real e sem histórico de vendas para medir conversão.
- Chaves de IA ainda precisam ser configuradas no ambiente publicado.
- Teste real de abordagem com clientes ainda não feito.

## Regras que as recomendações precisam respeitar

- LGPD: dados de empresa, com opção de descadastro respeitada.
- Respeitar termos de uso e bloqueios dos sites; nada de contornar CAPTCHA ou login.
- Sem disparo em massa que viole as regras do WhatsApp ou cause bloqueio do número e do domínio.
- Gasto com anúncios ou serviços pagos só com autorização do responsável.

## O que quero de você

1. **Diagnóstico.** Pontos fortes, falhas e riscos do que existe. Diga o que está superdimensionado para uma operação de uma pessoa e o que você cortaria.
2. **Comparação com o mercado.** Compare, em tabela, com:
   - CRMs e plataformas de prospecção B2B usados no Brasil e fora (inteligência de leads, dados de CNPJ, sinais de intenção de compra, automação de cadência);
   - como agências de marketing geram leads para negócios locais B2B;
   - como empresas de brindes, gráficas e fornecedores promocionais conquistam e mantêm clientes;
   - marketplaces e diretórios do nicho.
   Para cada um: o que fazem que não fazemos, quanto custa aproximadamente e se vale comprar, integrar ou construir. Cite as fontes com link e separe o que você confirmou do que está supondo.
3. **Todos os canais de aquisição.** Liste tudo que se aplica (busca paga, anúncios sociais, SEO local, perfil da empresa no Google, conteúdo, e-mail, WhatsApp, ligação, visita na região, LinkedIn, licitações, parcerias com organizadores de eventos, agências, buffets e gráficas, indicação, recompra, datas comemorativas e qualquer outro). Para cada um: esforço, custo, prazo até o primeiro cliente, volume esperado e como medir.
4. **Calendário de oportunidades** de 12 meses para brindes em São Paulo, com a antecedência certa para abordar cada uma.
5. **Máquina de prospecção.** Desenhe o fluxo completo para nunca faltar cliente: fontes, sinais, pontuação do lead (critérios e pesos), priorização, cadência de contato (dias, canal e texto), recuperação de quem não respondeu, recompra e indicação.
6. **Metas e números.** Quantos leads, contatos, propostas e vendas por semana são necessários, com as premissas explícitas e uma forma de corrigi-las com dados reais.
7. **Plano de ação** em 7, 30 e 90 dias, ordenado por retorno sobre esforço, separando o que é desenvolvimento, o que é rotina de vendas e o que exige dinheiro.
8. **Prompts de implementação.** Para as 5 melhorias mais importantes do sistema, escreva um pedido técnico pronto para eu entregar ao desenvolvedor (um assistente de código), com objetivo, telas, dados, regras e critério de pronto.

Antes de concluir, faça até 5 perguntas sobre o que mais mudaria suas recomendações (ticket médio, margem, capacidade de produção, clientes atuais, verba). Não pare para esperar as respostas: entregue a análise com premissas declaradas e coloque as perguntas no final.
