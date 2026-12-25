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
