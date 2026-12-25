# Fontes de feiras e eventos (edições 2027)

Consulta feita em 25/12/2026, sem login e sem contornar bloqueios. Os termos foram lidos por busca de palavras-chave (robô, coleta, scraping, reprodução, extração) e leitura de trechos. Isso não é parecer jurídico. Listas e páginas mudam: confira antes de ligar uma fonte.

## Resumo

Nenhuma fonte encontrada autoriza expressamente a coleta automática. Duas têm página de termos que não trata do assunto e robots.txt liberado (Show Safra e Eletrolar). Ligar a coleta nelas é uma decisão sua. O mais seguro é antes pedir autorização por e-mail ao organizador.

| Feira (cidade, data) | Lista | Termos | robots.txt | Formato | Teste com o parser atual | Situação |
|---|---|---|---|---|---|---|
| Show Safra MT (Lucas do Rio Verde; data 2027 não confirmada) | [lista](https://showsafra.hubev.com.br/mapa-2027/expositores/) | [termos](https://showsafra.hubev.com.br/termos-de-uso-e-politica-de-privacidade/): não tratam de coleta | libera a página | HTML | 181 itens (178 nomes distintos) | Automática, por sua decisão |
| Eletrolar Show (São Paulo, 21-24/06) | [lista](https://eletrolarshow.com.br/en/brazilian-exhibitors/) (só nacionais) | [termos](https://eletrolarshow.com.br/termos/): o texto é de privacidade, não trata de coleta | libera | JSON público | 77 itens, 34 com site | Automática, por sua decisão |
| Expomeat (São Paulo, 23-25/03) | [lista](https://expomeat.com.br/expositores-confirmados-pt) | não encontrados (só [privacidade](https://expomeat.com.br/privacy-policy-en)) | sem regra de bloqueio | HTML | 156 itens, 156 com estande | Pedir autorização |
| Expocine (São Paulo, 28/09-01/10) | [lista](https://expocine.com.br/expositores/) | não encontrados (`/termos-de-uso` dá 404; só [privacidade](https://expocine.com.br/politica-de-privacidade/)) | libera | HTML | 20 empresas | Pedir autorização |
| Expo Empreendedor (São Paulo, 9-10/07) | [lista](https://expoempreendedor.com.br/2027/expositores) | não encontrados (404) | sem regra de bloqueio | HTML | 44 itens (inclui patrocinadores e apoiadores) | Pedir autorização |
| Yes Móvel Show SP (São Paulo, 15-18/03) | [lista](https://eventos.yesmovelshow.com.br/eventos/1/yes-movel-show-sao-paulo-2027) | não encontrados (só [privacidade](https://eventos.yesmovelshow.com.br/politica-privacidade/)) | sem bloqueio efetivo | HTML | 196 itens | **Não usar como lista 2027** |
| Fruit Attraction São Paulo (6-8/04) | [lista](https://www.ifema.es/fruit-attraction-sao-paulo/en/2027-exhibitors-list/) (81 na página) | [aviso legal](https://www.ifema.es/en/legal-notice): proíbe reproduzir o conteúdo e obter material por meios não oferecidos pelo site | libera | HTML | não testada | Sem coleta |
| Plástico Brasil (São Paulo, 15-19/03) | [lista](https://www.plasticobrasil.com.br/a-feira/lista-expositores/) | [Informa Markets](https://www.informamarkets.com/terms-of-use/): proíbe outro uso dos trechos e armazená-los em sistema de recuperação sem autorização escrita | libera | não analisado | não testada | Sem coleta |
| Feira de Avicultura e Suinocultura NE (Caruaru, 22-24/09; ano não confirmado) | [lista](https://www.feiradaaviculturane.com.br/expositores) | não verificados | libera | página de 8 MB (o coletor aceita 2 MB) | não testada | Manual |
| FIMEC (Novo Hamburgo, 9-11/03) | [página](https://fimec.com.br/expositores) | não verificados | não verificado | não identifiquei a lista no HTML | não testada | Acompanhar |

**Yes Móvel Show:** os 196 nomes da página "2027" são exatamente os mesmos 196 da [página de 2025](https://eventos.yesmovelshow.com.br/eventos/1/yes-movel-show-sao-paulo-export-2025). Não é prova de presença em 2027 e criaria oportunidades falsas. Peça a lista confirmada ao organizador.

## Cadastro em /radar/fontes

Use "Frequência em horas" = 168 (semanal). Marque "Conferi os termos e há permissão para coleta automática" **somente** se isso for verdade. Sem essa marca, a fonte fica salva e não coleta.

### Show Safra
- Nome: `Show Safra MT 2027`
- Tipo: Lista pública (HTML)
- URL: `https://showsafra.hubev.com.br/mapa-2027/expositores/`
- Link dos termos: `https://showsafra.hubev.com.br/termos-de-uso-e-politica-de-privacidade/`
- Segmento: `Agronegócio` / Região: `MT`

Antes de salvar, acrescente `startsOn` e `endsOn` (AAAA-MM-DD) em `event` quando confirmar a data. Sem data, não há prazo de abordagem.

```json
{"event":{"name":"Show Safra Mato Grosso 2027","city":"Lucas do Rio Verde","state":"MT","url":"https://showsafra.hubev.com.br/mapa-2027/expositores/"},"selectors":{"item":"article.expositor-card","name":".expositor-card__name","link":"a.expositor-card__link"}}
```

### Eletrolar Show
- Nome: `Eletrolar Show 2027 (nacionais)`
- Tipo: API (JSON)
- URL: `https://eletrolarshow.com.br/wp-json/eletrolar/v1/expositores`
- Link dos termos: `https://eletrolarshow.com.br/termos/`
- Segmento: `Eletroeletrônicos` / Região: `SP`

```json
{"records":"exhibitors","itemsPath":"","fields":{"company":"name","domain":"site","booth":"stand"},"event":{"name":"Eletrolar Show All Connected 2027","city":"São Paulo","state":"SP","startsOn":"2027-06-21","endsOn":"2027-06-24","url":"https://eletrolarshow.com.br/en/brazilian-exhibitors/"}}
```

O JSON não traz link por empresa; a evidência registrada é o `event.url`. Limite do sistema: fontes do tipo API não marcam a lista do evento como "publicada" (só a lista HTML faz isso). Os estandes vieram vazios em 25/12/2026. Há também um endpoint de internacionais (`/wp-json/eletrolar-internacional/v1/expositores`), que não testei.

### Somente após autorização do organizador
Para estas, o campo "Link dos termos" deve apontar para os termos ou a autorização que você receber.

**Expomeat** (Lista pública, `https://expomeat.com.br/expositores-confirmados-pt`, Alimentos, SP)
```json
{"event":{"name":"Expomeat 2027","city":"São Paulo","state":"SP","startsOn":"2027-03-23","endsOn":"2027-03-25"},"selectors":{"item":"li.item_small","name":".BD_small-info h1","booth":".BD_small-info span"}}
```
A página tem links sem a aspa final, que faziam o leitor perder 20 das 156 empresas. O ajuste está em `src/modules/radar/html.ts` e precisa estar publicado antes de coletar.

Não configurei o campo de site: há empresas cujo "site" é o Instagram, e o sistema casaria empresas diferentes pelo domínio `instagram.com`.

**Expocine** (Lista pública, `https://expocine.com.br/expositores/`, Cinema, SP)
```json
{"event":{"name":"Expocine 2027","city":"São Paulo","state":"SP","startsOn":"2027-09-28","endsOn":"2027-10-01"},"selectors":{"item":".h27-pt div.grid-exhibitors__item","name":".grid-exhibitors__name"}}
```

**Expo Empreendedor** (Lista pública, `https://expoempreendedor.com.br/2027/expositores`, Empreendedorismo, SP)
```json
{"event":{"name":"Expo Empreendedor 2027","city":"São Paulo","state":"SP","startsOn":"2027-07-09","endsOn":"2027-07-10"},"selectors":{"item":"a","name":".card_expositores_titulo"}}
```

## Caminho manual (/radar/importar)

Quando a coleta automática não for permitida:

1. Peça ao organizador a lista de expositores e a autorização de uso. Onde os termos proíbem reproduzir ou armazenar (Fruit Attraction, Informa Markets), importar uma cópia feita à mão do site também pode violá-los.
2. Monte um CSV (ou XLSX) com o cabeçalho abaixo. Só `Empresa` é obrigatório. Máximo de 500 linhas e 1 MB por arquivo.

```csv
Empresa;CNPJ;Site;Estande;Papel;Link
Empresa Exemplo Ltda;;exemplo.com.br;A12;expositor;https://exemplo.org/lista
```

3. Deixe `Site` vazio quando for rede social (Instagram, Facebook, LinkedIn).
4. Em `/radar/importar`, envie o arquivo, confira a prévia e escolha ou crie o evento (nome com o ano e datas).
5. Marque "lista oficial" só se o arquivo veio do organizador e é da edição escolhida.

Para uma empresa isolada, use `/radar/pesquisa` com o link da evidência.

## Não verificado

- Data oficial do Show Safra 2027 (agregadores de terceiros indicam março).
- Se as listas de Show Safra, Eletrolar, Expomeat e Expocine repetem a edição anterior. As páginas se apresentam como 2027, mas não comparei edições. Na Expo Empreendedor, 27 dos 44 nomes de 2027 também estão na lista de 2026.
- O regulamento 2027 do Show Safra (PDF) não pôde ser lido; pode conter a data ou regras sobre a lista.
- Completude: listas de expositores crescem até a feira.
- Fontes de calendário em RSS, iCal ou JSON (para cadastrar eventos sem expositores): não encontrei nenhuma nas poucas tentativas feitas. O tipo "Lista pública (HTML)" lê só expositores, não calendários.
- Termos da RX (Feicon e outras) e de outros organizadores não listados.

## Segunda rodada: feiras de 2027 (25/12/2026)

Mesmas regras: sem login, sem contornar bloqueios, sem gravar no banco. As configurações abaixo foram testadas com `parseSource` sobre a página baixada. "Termos não encontrados" não é permissão: a decisão (ou o pedido de autorização) é sua. A coleta automática também exige preencher "Link dos termos"; sem uma página de termos ou uma autorização, deixe a fonte desligada. Verificamos só o rótulo da edição na página, não comparamos com a edição anterior (salvo onde indicado).

### Candidatas

| Feira | Data e cidade | Lista | Itens | Termos | Ressalvas |
|---|---|---|---|---|---|
| Intermach 2027 (metalmecânica) | 13-16/07, Joinville/SC | [lista](https://intermach.com.br/lista-de-expositores/) | 139, todos com estande | não encontrados (nenhum link no site; organizadora Messe Brasil só tem política de aplicativos) | robots.txt com Content-Signal (ver abaixo) |
| Metalurgia 2027 (fundição) | 21-24/09, Joinville/SC | [lista](https://metalurgia.com.br/lista-expositores/) | 99 | não encontrados | robots.txt com Content-Signal |
| Tecnotêxtil Brasil 2027 (têxtil) | 27-30/04, Americana/SP (data de agregadores, confirmar) | [página](https://tecnotextilbrasil.com.br/quero-visitar/) | 90 (89 distintos) | não encontrados | título "Expositores Confirmados - 2027"; inclui entidades |
| Expo Construção Offsite 2027 (construção) | 15-18/06, São Paulo (data de agregadores, confirmar) | [lista 2027](https://www.expoconstrucaooffsite.com.br/expositoresconfirmados2027) | 15 | não encontrados | `/expositoresconfirmados` (sem 2027) é a lista de 2026: não usar |

Indício de que as listas são novas (não é prova): os arquivos de logotipo têm data de envio de 2026/07 a 2026/12 (Intermach) e 2026/10 a 2026/12 (Metalurgia).

Termos de Tecnotêxtil e Offsite: não encontrados no site da feira. No da organizadora da Tecnotêxtil (FCEM), a [página de expositor](https://conteudo.fcem.com.br/seja-expositor-tecnotextil-brasil-2027) não traz termos e `fcem.com.br` respondeu com erro 500. Na Offsite, o site da organizadora não foi localizado (um endereço presumido não respondeu) e a página inicial da feira passa do limite de tamanho do coletor, então não foi lida.

Content-Signal (Intermach e Metalurgia, Messe Brasil): o robots.txt libera `User-agent: *` com `search=yes,ai-train=no,use=reference`, declara reserva de direitos sobre as restrições e bloqueia robôs de IA (ClaudeBot, anthropic-ai, GPTBot, entre outros). O agente do Radar (RadarB2B) não está bloqueado. A política de privacidade de aplicativos da Messe Brasil não trata de coleta. Peça autorização a feiras@messebrasil.com.br antes de ligar. Esta pesquisa foi feita por um assistente de IA (Claude) usando o identificador do Radar; o bloqueio a robôs da Anthropic só foi visto depois da leitura das páginas.

```json
{"event":{"name":"Intermach 2027","city":"Joinville","state":"SC","startsOn":"2027-07-13","endsOn":"2027-07-16","url":"https://intermach.com.br/lista-de-expositores/"},"selectors":{"item":"a.edx-exhibitor-card","name":".edx-exhibitor-card-title","booth":".edx-exhibitor-card-booth"}}
```
```json
{"event":{"name":"Metalurgia 2027","city":"Joinville","state":"SC","startsOn":"2027-09-21","endsOn":"2027-09-24","url":"https://metalurgia.com.br/lista-expositores/"},"selectors":{"item":"li.lx-c","name":".lx-c__n","link":"a.lx-c__a"}}
```
Tecnotêxtil (URL da fonte: `https://tecnotextilbrasil.com.br/quero-visitar/`; acrescente `startsOn`/`endsOn` depois de confirmar):
```json
{"event":{"name":"Tecnotêxtil Brasil 2027","city":"Americana","state":"SP"},"selectors":{"item":"h4.mkd-title-holder","name":".mkd-tab-title-inner"}}
```
Offsite (a classe `comp-mt06p27p` é gerada pelo Wix e pode mudar):
```json
{"event":{"name":"Expo Construção Offsite 2027","city":"São Paulo","state":"SP"},"selectors":{"item":"div.comp-mt06p27p","name":"p.font_8"}}
```

### Somente com autorização escrita

**Expo Incêndio 2027** (12-14/05, São Paulo; [lista](https://expoincendio.com.br/lista-de-expositores/), 41 empresas). Os [termos](https://expoincendio.com.br/termos-de-uso/) não falam de robôs, mas dizem sobre o conteúdo do site: "É proibida a reprodução para fins comerciais sem autorização prévia por escrito."
```json
{"event":{"name":"Expo Incêndio 2027","city":"São Paulo","state":"SP","startsOn":"2027-05-12","endsOn":"2027-05-14","url":"https://expoincendio.com.br/lista-de-expositores/"},"selectors":{"item":"div.jet-listing-grid__item","name":"h2.elementor-heading-title","link":"a"}}
```

### Reconferidas

Configurações da primeira rodada seguem válidas; nenhuma página de termos foi encontrada; as três seguem como "pedir autorização". O manual do expositor da Expomeat (PDF) não foi lido.
- **Expomeat** (23-25/03, São Paulo): 156 itens, 156 com estande. A política de privacidade não trata de coleta.
- **Expocine** (28/09-01/10, São Paulo): 20 empresas. `/termos-de-uso/` dá 404.
- **Expo Empreendedor** (9-10/07, São Paulo): 44 itens (2026 tem 182), com patrocinadores e apoiadores.

### Descartadas

- **Bett Brasil** (4-7/05, São Paulo): os [termos da Hyve](https://hyve.group/terms-of-use/) dizem "You may not obtain or attempt to obtain any materials or information through any means not intentionally made available" e proíbem reprodução sem permissão (a política de privacidade no site da Bett aponta para esses termos).
- **Abrin** (brinquedos): os [termos da Francal](https://francal.com.br/termos-de-uso/), organizadora, vedam "usar os materiais para qualquer finalidade comercial" (o texto cita o site da Francal; o site da Abrin só tem privacidade). A página entrega só 20 linhas por vez, de 155.
- **Escolar Office Brasil** (01-04/08, São Paulo): mesmos termos, e a lista publicada é a de 2026.
- **MundoGEO Connect / DroneShow** (15-17/06, São Paulo): os [termos](https://mundogeo.com/termos-condicoes/) proíbem a "reprodução parcial ou total do conteúdo".
- **Feira EBS** (21-22/07, São Paulo): a lista é da última edição (2026).
- **Fenasan**: a lista publicada indica a edição de outubro de 2026.
- **Interplast**: a lista é a de 2026.
- **ExpoCannabis**: a página de expositores é a de 2026.
- **Show Rural Coopavel**: robots.txt responde 403; o coletor não acessa.

Busca não exaustiva. Ficaram sem verificar: FIMMA (erro 500 em um endereço presumido), Fiema Brasil e Expominério.
