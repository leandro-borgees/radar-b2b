# Redesenho visual — LOTE 0 (plano)

> Baseado no pacote `radar-redesenho-telas.zip` (81 mockups HTML + README), pedido do Leandro em 29/12/2026. Conferido: README lido inteiro, navegado em desktop e mobile (index, fila de contato, empresas para prospectar, central comercial em 375px — bottom nav Hoje/Fila/Funil/WhatsApp/Mais confirmado ao vivo), inventário de rotas comparado rota a rota contra o repositório real.

## 1. Inventário: mockup × rota real

**Resultado da comparação (81 rotas do README × 81 `page.tsx` do repositório, a partir de `origin/main` em `b028d75`): correspondência 1:1 exata.** Nenhuma rota mudou de nome, nenhuma tela do mockup ficou órfã, nenhuma rota do repositório ficou sem mockup. A única novidade é `/empresas/prospectar`, que já existe como rota real (da captação automática, PR #4/#5) mas **ainda não está no menu publicado** (`NAV_GROUPS` em `src/lib/roles.ts:14-49`, 22 itens em 6 grupos) — o mockup já a inclui em "Inteligência", com badge "Novo". Confirmo essa mesma posição no plano.

Tabela completa (81 linhas) em anexo: [`docs/superpowers/specs/2026-12-29-redesenho-visual-inventario.md`](../specs/2026-12-29-redesenho-visual-inventario.md). Nenhuma linha tem observação além de "existe igual" — por isso não a reproduzo aqui.

## 2. Onde tokens e componentes vão morar

- **Tokens:** Tailwind v4 (`tailwindcss@4.3.3`, CSS-first). Os tokens do mockup (`assets/radar.css:4-16`: `--bg`, `--surface`, `--ink`, `--line`, `--green`, `--amber`, `--red`, raios, sombra) viram um bloco `@theme` em `src/app/globals.css`, como variáveis `--color-*`/`--radius-*`/`--shadow-*` do Tailwind — gera classes utilitárias (`bg-surface`, `text-ink`, `rounded-lg`) automaticamente, sem arquivo de config separado.
- **Fonte:** Inter via `next/font/google` (self-hosted pelo Next, sem chamada externa em runtime) — decisão de implementação, como o README deixou em aberto.
- **Ícones:** o mockup usa um sprite SVG próprio (`<symbol id="i-...">`, traço consistente). Viro um arquivo `src/components/icons.tsx` com os símbolos usados, cada um exportado como componente (`<IconHome />` etc.), sempre com `aria-hidden` + rótulo de texto ao lado (regra 7 do prompt).
- **Componentes compartilhados**, substituindo/estendendo `src/components/ui.tsx` (hoje: `PageHeader`, `Card`, `Field`, `Table`, `Empty`, `Badge`, `Flash`, `Pagination` em paleta stone/emerald genérica):
  - `Shell` (sidebar agrupada desktop + bottom nav mobile) — hoje é `main-nav.tsx` + `layout.tsx`; mantenho a estrutura (`NAV_GROUPS` de `roles.ts`, filtro por papel) e troco só a casca visual.
  - `GlobalSearch` (Ctrl+K) — novo, client component, busca por rota + ação principal; Enter nunca dispara ação destrutiva (filtro explícito no handler).
  - `IndicatorCard` (KPI com número grande) — novo, substitui blocos ad-hoc espalhados pelas telas atuais.
  - `Queue`/`ListItem` (fila/lista com 1 filtro de chip visível + "Filtros") — novo.
  - `Drawer` (criação/edição lateral) — novo; formulários de criação migram de "aberto na página" para drawer, por tela, no lote que os contém.
  - `EmptyState` (vazio + próximo passo) — substitui `Empty` atual, mesma regra de zero-honesto-vs-desconhecido.
  - `NextStepBanner` (faixa escura de próximo passo, 1 por tela) — novo.
  - `StatusBadge` (estado/permissão, sempre com texto) — estende `Badge` atual.
  - Mantidos sem mudança de contrato: `PageHeader`, `Field`, `Table`, `Pagination`, `Flash` — só trocam classe, não assinatura, pra não tocar nas 81 páginas de uma vez.

## 3. Navegação final

- **Desktop:** sidebar agrupada, mesmos 6 grupos de `NAV_GROUPS`, acrescentando "Para prospectar" em Inteligência (com o badge "Novo" só enquanto a feature for recente — removo o badge num lote futuro, fora deste redesenho). Teto de largura de conteúdo 1240px no `<main>`.
- **Mobile:** barra inferior fixa com 5 itens fixos — Hoje, Fila (`/vendas`), Funil, WhatsApp, Mais — igual ao mockup. "Mais" abre a lista completa dos 6 grupos (mesmo componente do desktop, em drawer/sheet).
- **Busca global Ctrl+K:** nova, cobre as 81 rotas + ações principais (ex. "Aprovar selecionadas", "Nova cotação"). Enter nunca aciona ação destrutiva/de emergência — lista de ações elegíveis para Enter é um allowlist explícito, não um blocklist.
- **Fora do menu de propósito, alcançáveis por busca/links internos:** todas as rotas `[id]`/`[token]` de detalhe (não fazem sentido como item de menu), `/operacoes` (já é link solto hoje, mantenho), `/sem-acesso`, `/senha*`, `/convite/[token]`, `/login` (acesso, sem sidebar).

## 4. O que NÃO muda

Regras de negócio, banco, integrações, permissões, textos de regra (ex. zero honesto vs. desconhecido, avisos de simulação/desligado) e todo `src/modules/**`. Nenhuma `action.ts` ganha novo campo ou novo efeito. Fotos de referência do pacote (licença não confirmada) **não sobem para produção** — toda tela com foto-herói (catálogo, produção, login) recebe placeholder com texto alternativo honesto ("foto da Geobrindes pendente") até existir foto própria, sinalizado tela a tela no lote que a contém. Superfícies públicas (`/s`, `/p`, `/arte`) não são recriadas neste ciclo.

## 5. Plano de lotes

### LOTE 1 — Fundação
**Telas de negócio:** nenhuma muda de regra. **Entrega:** tokens (`globals.css` `@theme`), fonte Inter, `icons.tsx`, `Shell`/`MainNav` novo, `GlobalSearch`, `EmptyState`, estado de carregamento com esqueleto, página 404 na identidade nova, `IndicatorCard`, `StatusBadge`. **Risco:** médio — toca o layout raiz (`src/app/(app)/layout.tsx`), afeta as 81 telas ao mesmo tempo. **Prova:** screenshot de 3 telas (uma de cada grupo) + suíte completa (`npm test`, `npm run test:ui`, `npm run typecheck`, `npm run lint`) sem regressão — nenhuma mudança de asserção esperada, só visual.

### LOTE 2 — Central, inteligência e comercial (24 telas)
Início, hoje, assistente, radar + 5 subtelas, sinais + 2 subtelas, localizar empresas, **prospectar** (adiciona ao menu), fila de contato, funil + 2 subtelas, empresas + 4 subtelas, cadências. **Risco:** médio-alto (maior volume; fila de contato e funil têm formulário/drawer). **Prova:** screenshot desktop+mobile das 24, suíte completa.

### LOTE 3 — Conversa, venda, marketing e anúncios (19 telas)
WhatsApp + 4 subtelas, cotações + 4 subtelas, marketing + 4 subtelas, anúncios + 3 subtelas. **Risco:** alto — cotação tem a separação custo/margem (visão interna vs. cliente) mais sensível a erro de mexer na regra junto com o visual; anúncios tem o estado "simulação/pausado/teto" que não pode virar "ativo" por acidente visual. **Prova:** screenshot + suíte + conferência manual de que nenhum rótulo de estado (simulação/desligado/pausado) sumiu.

### LOTE 4 — Operação, administração e acesso (26 telas)
Catálogo + 2 subtelas (5 heróis com placeholder de foto), kits + 1, artes + 1, produção + 1, carteira, agentes + 1, relatórios, configurações + 13 subtelas, login/convite/senha×2/sem-acesso/operações. **Risco:** médio — muitas telas mas maioria só lista/formulário simples; `configuracoes/provedores` ("O que falta ligar") precisa continuar honesto sobre cada integração. **Prova:** screenshot + suíte + conferência de que nenhuma integração mudou de estado "ligado" sem o dono ter feito isso.

### LOTE 5 — Revisão visual completa
Passar pelas 81 telas em 1440px e 390px, tela a tela, lista do que foi conferido em cada viewport, corrigir overflow/truncamento/ícone descontrolado. **Risco:** baixo (não deveria mudar comportamento, só polimento). **Prova:** lista das 81×2 conferências + suíte completa.

## 6. Aceite (todos os lotes)
Screenshots desktop (~1440px) e mobile (~390px); `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:ui` sem regressão, comandos e resultado citados; nenhuma tela em branco/404 interno/form aberto antes da lista/dropdown sem busca; registro do que fica não verificado (foto própria, integração real, fonte) em vez de "pronto"; parar e esperar aprovação do Leandro antes do próximo lote.
