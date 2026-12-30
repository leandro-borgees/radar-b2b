# Redesenho visual premium v2 — LOTE 0 (plano)

> Baseado no prompt do Leandro de 30/12/2026 e no pacote `radar-redesenho-premium.zip`
> (README do pacote, HEAD de referência `b028d75`). Parte do sistema real já no estado
> pós-PR #7 (v1 mesclada, `origin/main` em `a31167a`). Worktree: `.worktrees/redesenho-visual-v2`,
> branch `redesenho-visual-v2`.

## 1. Rotas: mockup → rota real, divergências desde a v1

Conferido rota a rota: `git ls-tree origin/main -- src/app/(app)` (74) + 7 rotas de
acesso fora do grupo (`/`, `/login`, `/convite/[token]`, `/senha`, `/senha/nova`,
`/sem-acesso`, `/operacoes`) = **81, idêntico ao inventário do pacote**. Diff de arquivo
entre `b028d75` (base do inventário do pacote) e `origin/main` atual mostra só edição de
conteúdo dentro das páginas já existentes (o próprio PR #7) — **nenhuma rota nova, renomeada
ou removida nesse intervalo**. Não há divergência a registrar.

As 81 linhas do README do pacote (seção "Inventário — 81 telas") valem como a tabela
mockup→rota; não repito aqui por ser extensa e já estar correta.

**Carteira (`/carteira`):** mockup confirma — descontinuada do menu, mas a rota continua
existindo (nenhum dado apagado, nenhum código de rota removido). Ação do lote 1:
- Remover a entrada `{ href: "/carteira", label: "Carteira e pós-venda", ... }` de
  `NAV_GROUPS` em `src/lib/roles.ts` (grupo "Operação").
- A rota `/carteira/page.tsx` e as sub-rotas (`/carteira/feedback`, etc. — essas já nem
  existem em `origin/main`, só em `radar-4.0`) continuam no código, acessíveis por link
  direto e pela busca `Ctrl+K` (ver `global-search.tsx`, que varre rotas, não o menu).
- Nenhuma tabela, policy de RLS ou dado é tocado.

## 2. Tokens v2 — onde substituem os da v1

Arquivo único de tokens: `src/app/globals.css` (bloco `@theme`), mesmo arquivo que a v1
já centralizou. Mapeamento direto dos nomes atuais (Tailwind v4, prefixo `--color-*`) para
os valores do pacote (`assets/radar.css` do zip, prefixo `--*` sem o `color-`):

| Token atual (v1, quente) | Valor v1 | → | Valor v2 (Cofre/Gelo/Ouro) | Papel |
|---|---|---|---|---|
| `--color-bg` | `#F5F1E8` | → | `#EEF3F0` | fundo |
| `--color-bg2` | `#EFE9DC` | → | `#E3EBE7` | fundo secundário / Gelo puro |
| `--color-surface` | `#FFFDF7` | → | `#FCFDFB` | superfície |
| `--color-surface2` | `#FBF8F0` | → | `#E9F0EB` | superfície secundária |
| `--color-ink` | `#18221C` | → | `#11322B` | texto forte / Verde Cofre |
| `--color-ink2` | `#3D4A41` | → | `#2E4A42` | texto secundário forte |
| `--color-muted` | `#5C675E` (já escurecido na v1/LOTE 5 p/ AA) | → | `#4E665C` | texto secundário |
| `--color-faint` | `#98A29A` | → | `#7A9186` | texto apoio |
| `--color-line` | `#E2DAC9` | → | `#D3DED6` | linha |
| `--color-line2` | `#D5CBB4` | → | `#B9C9BE` | linha forte |
| `--color-red` / `--color-red-soft` | `#B42318` / `#FBE9E6` | = | iguais no pacote | erro (sem mudança) |
| `--color-blue` / `--color-blue-soft` | `#175CD3` / `#E6EEFB` | → | `#1D5C73` / `#E0EDF2` | informação |

Tokens que **mudam de papel**, não só de valor — aqui a v1 usava verde como cor de ação
(botão primário) e âmbar com parcimônia; a v2 inverte: Ouro vira ação, Verde Cofre vira
identidade/sucesso:

| Papel | v1 | v2 |
|---|---|---|
| Ação (botão primário, ativo, foco) | `--color-green #0B5B43` / hover `--color-green-deep #073F30` | **novo** `--color-gold #D4A845` / hover `--color-gold-hover #C79A35`, texto sobre Ouro = `--color-cofre #11322B` (nunca branco) |
| Sucesso | reaproveitava o verde de ação | `--color-green #17634C` / deep `#14503D` / soft `#DCEEE3` — agora é só estado de sucesso, não botão |
| Alerta | `--color-amber #B95E0B` / soft `#F8EAD8` / ink `#7A4A12` | `--color-amber #9A5B0B` / soft `#F7EAD3` (renomeio de papel: "alerta", não mais usado como acento neutro) |
| Identidade/sidebar | sem token dedicado (usava `--color-ink`) | **novo** `--color-cofre #11322B`, `--color-cofre-deep #0B241E` — sidebar, faixa de destaque, painel de acesso |
| Ouro texto sobre claro | — | **novo** `--color-gold-deep #7C5A10`, fundo suave `--color-gold-soft #F6ECD2`, linha `--color-gold-line #E4CF9A` |

Ação no LOTE 1: reescrever o bloco `@theme` inteiro (não é só trocar hex — `buttonCls` e
tudo que referencia `bg-green` como botão primário precisa apontar pra `bg-gold` com
`text-cofre`, não `text-white`). Contraste a validar de novo com a mesma fórmula manual
usada no LOTE 5 da v1 (o README do pacote já traz os pares AA prontos, listados acima).

## 3. Componentes compartilhados — o que muda e o que nasce

Mudam (mesmo arquivo, nova aparência):
- `src/components/ui.tsx`: `buttonCls` (verde→ouro, texto branco→cofre), `ghostCls`,
  `dangerGhostCls`, `Table` (cabeçalho ganha fundo Gelo + sombra de rolagem nas bordas —
  ver item 4), `IndicatorCard` (filete Ouro + rótulo editorial), `EmptyState` (passa a
  exigir um próximo passo, não só texto genérico), `NextStepBanner`, `Badge`/`StatusBadge`
  (tons usam os novos `--color-*`).
- `src/app/(app)/main-nav.tsx`: sidebar vira a única massa escura (Cofre), item ativo em
  Ouro; a folha "Mais" (já existe, mostra os 6 grupos com ícone — `NAV_ICON`) passa a ter
  fundo claro com estado ativo e busca, conforme pedido.
- `src/app/(app)/global-search.tsx`: busca `Ctrl+K` já existe e já lista rotas — ajustar
  só para abrir em pílula/grupos com ícone, sem mudar a lógica de busca.
- `src/app/(app)/layout.tsx`, `src/app/globals.css`: aplicação dos tokens no shell.

Nascem (não existem hoje como componente, viram genuinamente novos):
- **Faixa de destaque Cofre** (`NextStepBanner` de hoje não cobre isso — é maior, com
  estatística) para `/inicio`, `/hoje`, `/catalogo`, `/relatorios` — único lugar onde a
  massa escura aparece fora da sidebar, no máximo uma por tela.
- **Tabela com rolagem indicada por sombra** — hoje o `Table` genérico não sinaliza
  overflow; vira um wrapper que soma sombra nas bordas quando há `scrollLeft`/`scrollWidth`
  (mobile vira cartão em telas específicas, caso a caso, não no componente genérico).
- **Upload desenhado** (dropzone com ícone/preview) para substituir os `<input type=file">`
  nativos espalhados pelo código (catálogo, artes, importação, sinais — mesmos arquivos
  mexidos no LOTE 5 da v1 por causa do overflow).
- **Dropdown com busca** para listas longas (oportunidade/categoria/tipo de sinal, e
  qualquer `<select>` com mais de ~12 itens) — componente novo, usado onde a lista hoje é
  um `<select>` cru.

## 4. Como cada lote vai ser provado

- Screenshots desktop (~1440px) e mobile (~390px) de cada tela do lote, via browser do
  Claude Code (`mcp__Claude_Browser__*`), comparadas lado a lado com o `.html` equivalente
  do pacote.
- `npm run lint`, `npx tsc --noEmit`, `npm test` sem regressão.
- `npm run test:ui` (crawler de telas/acessibilidade do projeto) sem nenhuma violação nova
  — e a rolagem horizontal pré-existente (catálogo/produto, artes, pendências) não pode
  reaparecer nem ser "herdada" sem registro.
- Lista tela a tela do que foi conferido em cada viewport, e lista separada do que ficou
  sem conferir — nunca declarar pronto sem essa lista.

## 5. O que NÃO muda

Regra de negócio, banco, migrações, integrações, papéis/permissões, separação
custo×margem, bloqueio de publicação por catálogo pendente, estados honestos
(desligado/simulação/falta conectar), linguagem sem jargão onde já existe, heróis do Vô
Cosmo, flags `ALLOW_LIVE_*`. Fotos de referência do pacote não sobem como foto oficial
(licença não confirmada). Superfícies públicas (`/s`, `/p`, `/arte`) continuam fora —
não recriar.

## Lotes (após aprovação deste plano, um por vez, parando entre eles)

1. Fundação v2 — tokens, sidebar Cofre, busca, "Mais", componentes compartilhados,
   404/carregamento/acesso, Carteira fora do menu.
2. Central, inteligência e comercial (14 + 12 telas).
3. Conversa, venda, marketing e anúncios (10 + 9 telas).
4. Operação, administração e acesso (10 + 19 + 7 telas).
5. Revisão visual completa das 81 telas, desktop e mobile, contra os mockups.
