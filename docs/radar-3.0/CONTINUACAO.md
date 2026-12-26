# Radar 3.0 — ponto de continuação (26/12/2026)

Branch `radar-3.0`, a partir de `main` 8e7bec6, **publicada em `main` com as migrations aplicadas** (ver abaixo).
Regras do dono: no máximo 2 subagentes por vez, Sonnet ou Haiku, sem Opus, cuidando do limite de 5 h.

As 18 melhorias têm núcleo implementado e testado **só localmente** (N1). Não são a especificação completa e
nada foi homologado com provedor real nem em staging. Detalhe por item em `MATRIZ_FUNCIONAL.md`.
O verificador de tela (`bash tests/ui/ci.sh`, Supabase falso) abre as telas da 3.0 e passou; o envio dos
formulários novos ainda não é exercitado.

## Publicação (26/12/2026)
Publicado a pedido do dono, sabendo que não há backup restaurado: 0026–0040 aplicadas no Supabase de
produção (conferidas por hash contra os arquivos; dados existentes inalterados) e `main` em adb91ec, com CI
e Vercel verdes, `/api/health` ok. Antes disso, ensaio das migrations em bloco desfeito passou.
Código anterior: 8e7bec6 (as migrations só acrescentam ou substituem funções; os arquivos trazem a reversão).
**Ainda não verificado em produção:** telas novas com login, envio dos formulários, provedores, Storage,
concorrência e restauração de backup.

## Efeitos a conferir
A 0027 refaz só 7 dias na importação (dias antigos do mês contam verba cheia). Pela 0031 o gerente não aprova
abaixo do piso, e rascunhos aprovados por ele precisam de nova aprovação.

## Mudanças de comportamento
- Mensagem automática com preço, prazo, desconto ou garantia sem base fica retida e vira tarefa.
- Exceção abaixo do piso: só o proprietário. Custo em branco vira pendência.
- Link de proposta vence com a validade; margem é reconferida no link e no aceite.
- Salvar landing cria rascunho; o que está no ar só muda ao publicar. Páginas de campanha gravam o cookie `radar-v`.
- Aprovar peça exige conferir marca, direitos e CTA. Importar preço/custo exige confirmar a política.
- Anonimizar revoga links em aberto. Totais de `/relatorios` podem cair (perdidos, reabertos, cancelados).

## Para decidir (dono)
- Pedido perdido, reaberto e ganho de novo conta no mês original. Manter?
- Captura de material anônima vincula o contato a uma empresa pelo nome digitado (o formulário de cotação já
  faz igual). Manter?
- Regularizar Q22-02/06/07/08/11: segundo Supabase, credenciais de teste, amostra de 30–50 empresas.

## Pendências de código conhecidas
- Margem: pisos por quantidade, segmento e campanha. Funil: eventos canônicos e cenários salvos.
- Qualidade: revisão semântica por IA, pós-execução e anúncios. Memória: ligar a atendimento, proposta e diretor.
- Sazonal: cancelar campanha não registra a despublicação nem encerra o teste A/B.
- Gmail sem corpo/anexos; Agenda só leitura; publicação em rede social e avaliações só manual; PDF de proposta.
- Logs agregados e concorrência do worker (Q22-03).
- Revisão cruzada parcial em: executor de Ads, etapas de processos, retenção, conectores e reuniões.

## Branch `radar-3.1` (26/12/2026, **publicada**: 0041 aplicada e conferida, `main` 482bcca, CI e Vercel verdes)
Cinco lacunas do prompt: piso de margem pelo id do produto (migration 0041); proposta pública com PDF (só texto), logo, fotos e "tirar dúvida"; pausa das campanhas no ar
durante a parada de anúncios; aprovações em português com motivo na reprovação; memória da empresa visível no
atendimento, na cotação e no briefing. Testes: 1251 ok, 2 pulados, 1 pendente; lint, typecheck e verificador de
tela (Supabase falso) ok. Nada testado com provedor real.

Para revisar: agentes automáticos não leem a memória (só pessoas veem); tirar produto de um orçamento pode manter
o piso antigo, também no aceite de propostas já publicadas (o dono aprova a exceção); cada pausa cria autorização
de 15 minutos; reprovar em `/processos` ainda não pede motivo; campanhas criadas direto na plataforma não entram.

## Branch `radar-3.2` (26/12/2026, **publicada**: `main` 35aaaf8, CI e Vercel verdes)
Quatro rodadas sobre as lacunas do prompt. Migrations `0043`–`0049` aplicadas e conferidas
(não há 0042). Testes: 1376 ok, 2 pulados, 1 pendente; lint, typecheck e verificador de tela (Supabase falso) ok. Nada testado
com provedor real nem com login.

Feito: atendimento pergunta personalização e logo; Skills usadas por atendimento, proposta e estúdio; kits com
estoque, tamanho, montagem e embalagem; reunião preenche CRM e cotação; fechamento mensal, delegar e margem no
diretor; pesquisa pós-venda; eventos, cenários e gargalos do funil; agenda e gatilhos de processos; blocos,
fotos e redirecionamento em páginas; materiais editáveis com visitas; filtros do estúdio; sazonal que cancela e
prepara rascunhos; propostas de anúncio com amostra mínima; fiscal em anúncios e peças, com IA só acrescentando
avisos; corpo de e-mail, documentos do Drive e lembretes da agenda.

**Conferir no uso:**
- Skill de qualificação em SUGESTÃO/APROVAÇÃO, se publicada, pausa a resposta automática quando a IA a usa.
- Instalar e publicar as Skills novas (`texto-de-material` e as dos dois processos); catálogo já instalado mantém
  gatilhos antigos; processo por evento passa a exigir agente ligado.
- Regra crítica do fiscal passa a bloquear publicar, reativar, exportar e agendar; a IA do fiscal consome o limite mensal.
- Divergência remota bloqueia reativar e mudar verba (pausar continua).
- Aprovar campanha sazonal cria rascunhos; o primeiro ciclo do diretor fecha o mês anterior.
- E-mail ou documento que cite pessoa anonimizada é apagado inteiro.

Continua em aberto: publicação direta em rede social; rascunho no Gmail (exige novo escopo); PDF/Word do Drive;
imagem no anúncio e proposta de público; gargalos de margem, follow-up, landing e tráfego; aceites H3 em staging.

## Branch `radar-3.3` (26/12/2026, **publicada**: `main` 39cd014, CI e Vercel verdes, migration `0051` aplicada)
Rascunho editado no diretor, imagem do estúdio no anúncio do Instagram, fiscal com IA nas mensagens, texto de
anexos, DOCX e PDF simples, gargalos de margem, preço, follow-up, páginas e tráfego, despublicação sazonal.
Testes: 1396 ok, 2 pulados, 1 pendente. O verificador de tela **não** foi rodado, a pedido do dono.
A conformidade com o prompt inteiro está em [CONFORMIDADE.md](CONFORMIDADE.md): 63 de 156 exigências atendidas.

## Branch `radar-3.4` (26/12/2026, **publicada**: `main` 78d5b79, CI e Vercel verdes, migration `0053` aplicada)
Cinco itens da conformidade. Testes: 1418 ok, 2 pulados, 1 pendente; verificador de tela não rodado.

- Conversões respeitam descadastro e supressão; exigir "Marketing autorizado" é opção em Privacidade (desligada).
- Formulários e webchat têm aviso; o link da política se informa em Site > Marca.
- Atendimento passa para pessoa após duas perguntas essenciais ignoradas e avança a etapa sozinho.
- Anúncios e sazonal conferem margem (sem gravação, embalagem e frete).
- Aceite leva a "Negociação" com tarefa de fechamento; e-mail de proposta inicia cadência, mesmo com a inscrição
  automática desligada, e encerra a de inbound/prospecção. Os e-mails só saem sozinhos no modo automático.
- Proposta e PDF com código, unidade ("un."), subtotal, frete e impostos (texto em Operação), logo e fotos.
  O PDF omite WebP, PNG entrelaçado ou de 16 bits e imagens acima de 3 MB no total.

## Branches `radar-3.5` e `radar-3.6` (26/12/2026, **publicadas**: `main` 3708748, CI e Vercel verdes)
Migrations `0055`–`0057` aplicadas e conferidas (não há 0054). Testes: 1471 ok, 2 pulados, 1 pendente.

- 3.5: bloqueios e receita em risco no diretor; prazo de processo escalona; aprovação antes de publicar página;
  antecedência sazonal editável; follow-up e opt-in nos materiais.
- 3.6: faturado/recebido e gasto de IA em Resultados; regras de margem com alçada; recebimento atrasado; painel de
  qualidade; retenção da memória (desligada); responsáveis em reuniões; depoimentos revogáveis no site.

**Conferir no uso:** marcar os alertas "Possível perda de receita" e "Recebimento atrasado" se as categorias já
tinham sido salvas; em Processos, "Instalar ou completar" e publicar os rascunhos; regra de margem nova ou maior
barra o envio e o aceite de proposta já publicada; a antecedência sazonal adianta cerca de 15 dias.

## Branch `radar-3.7` (26/12/2026, **publicada**: `main` a63b15e, CI com verificador de telas e Vercel verdes)
Migrations `0058` e `0059` aplicadas e conferidas. Testes: 1509 ok, 2 pulados, 1 pendente.

- Diretor sugere itens no calendário; marca orienta a escrita; desfazer mudança de verba; sugestão de pausa e de
  público (só Meta, por idade); janela de atribuição; frescor das métricas; campanhas externas em leitura.
- Kits com local de entrega, compatibilidade e comparação; custo por fornecedor, faixa e versão; margem realizada;
  PDF com logo e fotos (WebP e PNG entrelaçado ou que não seja 8 bits ficam de fora).

A contagem de `CONFORMIDADE.md` é anterior a esta branch e não foi refeita.
