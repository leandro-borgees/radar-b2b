# Busca de leads com contexto de evento e disparo por WhatsApp — Plano de implementação

> **Para quem executar:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam checkbox (`- [ ]`) para acompanhamento.

**Objetivo:** Na tela `/sinais`, um sinal novo (achado pela busca com IA) deixa de desaparecer para sempre depois de aparecer uma vez: passa a ser suprimido só dentro do mês civil em que foi visto, podendo reaparecer em outro mês. A ficha do sinal ganha contexto de evento quando houver, um campo de telefone e uma mensagem de abordagem sugerida e editável, com um botão que abre o WhatsApp já com o texto pronto.

**Arquitetura:** Estende a infraestrutura de Sinais que já existe (`research.ts`, `signals`, `/sinais`), sem tabela nova de "leads" e sem job automático. A supressão mensal é um filtro de leitura adicional em `unknown()`, independente da chave de deduplicação permanente (`dedupe_key`) e sem tocar a constraint única do banco. A mensagem sugerida é montada por um template determinístico (sem chamada a provedor de IA): o texto já cita empresa e evento, é sempre instantâneo e nunca depende de uma API externa disponível, e o campo é editável antes de abrir o WhatsApp — por isso uma chamada a IA para essa frase curta não agrega qualidade que justifique o custo, a latência e mais um caminho de falha. O disparo em si nunca é feito pelo sistema: é sempre um link `wa.me` que abre o WhatsApp do próprio operador.

**Tech Stack:** Next.js (App Router) / React Server Components, Supabase (Postgres + RLS), Zod, Vitest + PGlite.

**Spec:** `docs/superpowers/specs/2026-12-29-busca-leads-whatsapp-design.md`

## Global Constraints

- Falha fechada: nenhum passo trava a tela por falta de telefone, de evento casado ou por erro de rede — cada ausência vira um estado vazio ou campo em branco, nunca um erro para o usuário.
- Nenhuma mensagem é enviada pelo sistema; o único disparo é o clique do operador no link `wa.me` que ele mesmo abre.
- O telefone digitado na ficha do sinal não vira um registro de contato do CRM e não aciona nenhuma regra de supressão/LGPD — é só o necessário para montar o link.
- Migração nova: a atual mais alta aplicada é a 0065; esta usa 0066, sem reescrever as anteriores.
- Interface, textos e nomes de variáveis em português, como o resto do projeto.
- CRLF: os arquivos do projeto já usam esse fim de linha; preservar ao editar.

## Review Focus

- Mês virando no meio de uma sessão longa (busca rodando perto da meia-noite do fuso do workspace): a janela de supressão tem que usar `workspace.timezone`, não o relógio do servidor.
- Duas empresas com nomes quase iguais (ex.: "Gráfica Sol" e "Gráfica Sol Ltda") não podem ser tratadas como a mesma para fins de supressão mensal nem deixarem de ser suprimidas por uma pequena variação de grafia — usar a mesma normalização (`normalizeName`) já usada no dedupe por chave.
- Sinal sem `occurs_on` nem evento casado (ex.: `kind: "other"` ou `"news"`) não deve mostrar um bloco de "evento" vazio ou com `null` aparecendo na tela.
- Telefone digitado com formato inválido (poucos dígitos, letras) não pode virar um link `wa.me` quebrado — validar com `phoneE164` antes de montar o link, e não salvar o valor inválido.
- Empresa com mais de um sinal "evento" no mesmo mês (duas feiras diferentes) não pode fazer a supressão mensal esconder o segundo sinal, genuinamente diferente — a supressão é por nome de empresa dentro do mês (ver spec), então o segundo tipo de sinal para a mesma empresa no mesmo mês fica mesmo fora; isso é o comportamento pretendido (revisão por empresa, não por fato), então cobrir com um teste que deixa esse comportamento explícito em vez de surpreender quem ler o código depois.

---

### Task 1: Supressão mensal em `unknown()` (sem mexer em `dedupe_key`)

**Arquivos:**
- Modificar: `src/modules/intel/research.ts`
- Teste: `tests/research.test.ts`

**Interfaces:**
- Consome: `normalizeName` de `@/modules/radar/match` (já importado no arquivo).
- Produz: a assinatura de `unknown()` passa a receber o mês corrente (string `YYYY-MM-01`) como quarto parâmetro; `runResearch()` calcula esse valor a partir de `deps.today` (já existe) e passa adiante. Nenhuma outra função do projeto chama `unknown()` diretamente (é interna ao módulo), então não há mais ninguém para ajustar.

- [ ] **Passo 1: Escrever o teste que falha**

Em `tests/research.test.ts`, dentro de `describe("motor de pesquisa", ...)`, adicionar:

```ts
it("não repete a empresa no mesmo mês, mas libera em outro mês", async () => {
  const { db, saved } = fakeDb({ signals: [{
    company_name: "Clínica Sol", dedupe_key: "outro-fato-qualquer", collected_at: "2026-12-01T00:00:00Z",
  }] });
  // Mesmo mês do sinal já salvo (today = 2026-12-26 no helper `run`): suprimido mesmo com dedupe_key novo.
  expect(await run(db)).toMatchObject({ added: 0, duplicates: 1, items: [] });
  expect(saved.signals).toHaveLength(1);
  // Mês seguinte: a mesma empresa pode aparecer de novo.
  const next = runResearch({ db, workspaceId: "w", userId: "u", today: "2027-01-05", search: deps(), autoSave: true },
    "clínicas com inauguração na zona leste");
  expect(await next).toMatchObject({ added: 1, duplicates: 0 });
});
```

Isso exige que o `fakeDb` (mesmo arquivo) passe a filtrar de verdade por `gte` nas colunas de data, já que hoje `gte: () => q` não filtra nada. Ajustar o stub:

```ts
gte: (col: string, value: string) => { filters.push((r) => String(r[col] ?? "") >= value); return q; },
```

- [ ] **Passo 2: Rodar e confirmar que falha**

Rodar: `npx vitest run tests/research.test.ts -t "não repete a empresa no mesmo mês"`
Esperado: falha (hoje a empresa nunca é suprimida por mês; o teste espera `added: 0` na primeira chamada e `added: 1` na segunda).

- [ ] **Passo 3: Implementar a supressão mensal em `src/modules/intel/research.ts`**

Em `runResearch()`, calcular `const monthStart = \`${deps.today.slice(0, 7)}-01\`;` e passar para `unknown(db, workspaceId, result.items, monthStart)`.

Em `unknown()`, adicionar um terceiro parâmetro `monthStart: string` e, além das consultas `byKey`/`byUrl` que já existem, uma nova consulta:

```ts
const { data: sameMonth, error: monthError } = await db.from("signals").select("company_name")
  .eq("workspace_id", workspaceId).gte("collected_at", `${monthStart}T00:00:00`);
if (monthError) throw new Error(monthError.message);
const suppressed = new Set((sameMonth as { company_name: string }[]).map((s) => normalizeName(s.company_name)));
```

E trocar a linha do `.filter()` que já monta `fresh` para incluir a nova condição, ao lado das que já existem:

```ts
const fresh = items.filter((c) => !keys.has(dedupeKey(c)) && !pages.has(`${normalizeName(c.companyName)}|${sameUrl(c.sourceUrl ?? "")}`)
    && !suppressed.has(normalizeName(c.companyName)))
  .map((c) => ({ ...c, inCrm: matchCompany({ company: c.companyName }, companies).kind !== "new" }));
```

`duplicates` continua sendo `items.length - fresh.length`, então as exclusões por mês entram na mesma contagem sem precisar de outra variável.

- [ ] **Passo 4: Rodar os testes de novo**

Rodar: `npx vitest run tests/research.test.ts`
Esperado: todos passam, incluindo o novo e os que já existiam (a chamada repetida com `today` igual no teste "salva para revisão, separa hipótese e não duplica ao repetir" continua suprimindo pelo `dedupe_key`, que não mudou).

- [ ] **Passo 5: Commit**

```bash
git add src/modules/intel/research.ts tests/research.test.ts
git commit -m "feat: sinal já visto no mês não repete na busca, mas libera no mês seguinte"
```

---

### Task 2: Contexto de evento e mensagem sugerida (módulo puro)

**Arquivos:**
- Modificar: `src/modules/signals/signal.ts`
- Criar: `src/modules/signals/contact.ts`
- Criar: `supabase/migrations/0066_signal_phone.sql`
- Teste: `tests/signals.test.ts`

**Interfaces:**
- Consome: `Kind`, `KIND_LABEL` de `./signal.ts` (já exportados); `phoneE164` de `@/lib/format`.
- Produz: `EVENT_KINDS: Kind[]` exportado de `signal.ts`; de `contact.ts`, exportados `suggestContactMessage(input: { companyName: string; description: string; event: EventContext | null }): string` e o tipo `EventContext = { name: string; occursOn: string | null; city: string | null }`. A Tarefa 3 (página) consome os dois.

- [ ] **Passo 1: Migração aditiva**

Criar `supabase/migrations/0066_signal_phone.sql`:

```sql
-- 0066: telefone digitado na ficha do sinal, só para montar o link do WhatsApp.
-- Aditiva. Sem ela a tela de sinais funciona igual, sem o campo de telefone nem o botão.
-- Reversão: alter table public.signals drop column phone.
alter table public.signals add column phone text check (phone ~ '^[0-9]{12,15}$');
```

- [ ] **Passo 2: Escrever os testes que falham**

Em `tests/signals.test.ts`, novo `describe`:

```ts
describe("contexto de evento e mensagem sugerida", () => {
  it("cita o evento quando houver", () => {
    const msg = suggestContactMessage({ companyName: "Gráfica Sol", description: "Vai expor na feira.",
      event: { name: "Feira de Brindes 2027", occursOn: "2027-03-10", city: "São Paulo" } });
    expect(msg).toContain("Gráfica Sol");
    expect(msg).toContain("Feira de Brindes 2027");
  });
  it("sem evento, usa só a empresa e a descrição do sinal", () => {
    const msg = suggestContactMessage({ companyName: "Padaria Nova", description: "Vai inaugurar a segunda unidade.", event: null });
    expect(msg).toContain("Padaria Nova");
    expect(msg).toContain("inaugurar a segunda unidade");
    expect(msg).not.toMatch(/null|undefined/);
  });
  it("EVENT_KINDS cobre os tipos de participação em evento, não ocasiões próprias da empresa", () => {
    expect(EVENT_KINDS).toEqual(expect.arrayContaining(["exhibiting", "fair", "sponsor", "organizer", "convention", "university"]));
    expect(EVENT_KINDS).not.toContain("anniversary");
    expect(EVENT_KINDS).not.toContain("campaign");
  });
});
```

Ajustar o `import` no topo do arquivo para trazer `suggestContactMessage` e `EventContext` de `../src/modules/signals/contact` e `EVENT_KINDS` de `../src/modules/signals/signal` (seguir o caminho relativo que o resto do arquivo já usa).

- [ ] **Passo 3: Rodar e confirmar que falha**

Rodar: `npx vitest run tests/signals.test.ts -t "contexto de evento"`
Esperado: falha por `suggestContactMessage`/`EVENT_KINDS` não existirem ainda.

- [ ] **Passo 4: Implementar**

Em `src/modules/signals/signal.ts`, adicionar, perto de `OCCASIONS`:

```ts
/** Tipos em que a empresa participa de um evento de terceiros (ligam a events/participations); as demais ocasiões são da própria empresa. */
export const EVENT_KINDS: Kind[] = ["exhibiting", "fair", "sponsor", "organizer", "convention", "university"];
```

Criar `src/modules/signals/contact.ts`:

```ts
/** Mensagem de abordagem sugerida para um sinal: template determinístico, sempre editável antes de enviar. */
export type EventContext = { name: string; occursOn: string | null; city: string | null };

export function suggestContactMessage(input: { companyName: string; description: string; event: EventContext | null }) {
  const { companyName, description, event } = input;
  const when = event?.occursOn ? ` em ${event.occursOn.split("-").reverse().join("/")}` : "";
  const where = event?.city ? ` em ${event.city}` : "";
  const occasion = event ? `participação da ${companyName} em ${event.name}${when}${where}` : `${description.replace(/\.$/, "")}`;
  return `Olá! Vi a notícia sobre ${occasion}. Trabalhamos com brindes personalizados para esse tipo de ocasião — `
    + `topa conversar sobre uma proposta para a ${companyName}?`;
}
```

- [ ] **Passo 5: Rodar os testes**

Rodar: `npx vitest run tests/signals.test.ts`
Esperado: todos passam.

- [ ] **Passo 6: Commit**

```bash
git add supabase/migrations/0066_signal_phone.sql src/modules/signals/signal.ts src/modules/signals/contact.ts tests/signals.test.ts
git commit -m "feat: contexto de evento e mensagem de abordagem sugerida para sinais"
```

---

### Task 3: Telefone, mensagem e botão de WhatsApp na ficha do sinal

**Arquivos:**
- Modificar: `src/app/(app)/sinais/actions.ts`
- Modificar: `src/app/(app)/sinais/page.tsx`
- Criar: `src/app/(app)/sinais/signal-contact.tsx`
- Teste: `tests/ui/flows.ts` (lista de rotas/ações cobertas pelo verificador de telas, se o padrão do arquivo pedir uma entrada por formulário novo — conferir o arquivo antes de decidir se precisa de entrada nova ou se a cobertura de `/sinais` já existente basta)

**Interfaces:**
- Consome: `EVENT_KINDS` de `@/modules/signals/signal`; `suggestContactMessage`, `type EventContext` de `@/modules/signals/contact` (Tarefa 2); `phoneE164` de `@/lib/format` (já existe).
- Produz: server action `saveSignalPhone(form: FormData)` em `actions.ts`, usada só por `signal-contact.tsx`.

- [ ] **Passo 1: Server action**

Em `src/app/(app)/sinais/actions.ts`, adicionar:

```ts
export async function saveSignalPhone(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  const phone = phoneE164(String(form.get("phone") ?? ""));
  if (!id) return fail(back, "Sinal inválido.");
  if (form.get("phone") && !phone) return fail(back, "Telefone inválido.");
  const { error } = await supabase.from("signals").update({ phone }).eq("workspace_id", workspace.id).eq("id", id);
  if (error) return fail(back, error.message);
  revalidatePath(back);
  done(back, "Telefone salvo.");
}
```

Importar `phoneE164` de `@/lib/format` no topo do arquivo.

- [ ] **Passo 2: Componente de contato**

Criar `src/app/(app)/sinais/signal-contact.tsx` (componente cliente), copiando o padrão de `src/app/(app)/whatsapp/wa-draft.tsx` (textarea editável + link `https://wa.me/{telefone}?text=...`) mas sem a checagem de link de proposta (`checkDraftLink`), porque um sinal nunca tem link de proposta no texto sugerido:

```tsx
"use client";
import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";
import { saveSignalPhone } from "./actions";

export function SignalContact(props: { signalId: string; phone: string | null; suggested: string }) {
  const [phone, setPhone] = useState(props.phone ?? "");
  const [draft, setDraft] = useState(props.suggested);
  return (
    <div className="mt-2 space-y-2 rounded-md border border-stone-200 p-2">
      <form action={saveSignalPhone} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={props.signalId} />
        <input className={inputCls + " !w-44"} name="phone" value={phone} onChange={(e) => setPhone(e.target.value)}
          placeholder="Telefone (WhatsApp)" aria-label="Telefone para contato" />
        <button className={buttonCls}>Salvar telefone</button>
      </form>
      <textarea aria-label="Mensagem sugerida" className={inputCls} rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
      {phone ? (
        <a className={buttonCls} target="_blank" rel="noopener noreferrer"
          href={`https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(draft)}`}>
          Entrar em contato (WhatsApp)
        </a>
      ) : <p className="text-sm text-stone-600">Salve um telefone para abrir o WhatsApp.</p>}
    </div>
  );
}
```

- [ ] **Passo 3: Ligar na página**

Em `src/app/(app)/sinais/page.tsx`:
- Incluir `phone` no `select` da consulta de sinais (tipo `Row` ganha `phone: string | null`).
- Para sinais com `s.company_id` e `EVENT_KINDS.includes(s.kind)`, buscar o evento casado via `participations`/`events` (uma consulta por página, agrupando os `company_id` dos sinais da página numa única query, no mesmo estilo das outras consultas em lote já feitas no arquivo — ver `by()` em `src/modules/companies/memory.ts` como referência de padrão, sem copiar o arquivo inteiro).
- Montar `EventContext | null` por sinal e chamar `suggestContactMessage({ companyName: s.company_name, description: s.description, event })`.
- Renderizar `<SignalContact signalId={s.id} phone={s.phone} suggested={mensagem} />` dentro do `<li>` de cada sinal, junto dos botões que já existem (Aceitar/Descartar), só para `status === "new" || status === "needs_review"`.

- [ ] **Passo 4: Verificar as telas**

Rodar: `npm run test:ui`
Esperado: 0 regressões; a ficha do sinal mostra o campo de telefone e, com telefone salvo, o botão de WhatsApp.

- [ ] **Passo 5: Rodar a suíte completa**

Rodar: `npm test`
Esperado: todos os testes passam (os das Tarefas 1 e 2 inclusive).

- [ ] **Passo 6: Commit**

```bash
git add src/app/\(app\)/sinais/actions.ts src/app/\(app\)/sinais/page.tsx src/app/\(app\)/sinais/signal-contact.tsx
git commit -m "feat: telefone, mensagem sugerida e botão de WhatsApp na ficha do sinal"
```

---

## O que fica pendente depois deste plano (fora de escopo, por decisão do dono)

- Aplicar a migração 0066 em produção e dar push/merge: só com pedido explícito do dono, como nas migrações anteriores.
- Monitoramento de anúncios (Google/Meta Ads): tratado à parte, depois desta entrega.
