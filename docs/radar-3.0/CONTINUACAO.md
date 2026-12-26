# Radar 3.0 — ponto de continuação (26/12/2026)

Branch local `radar-3.0`, a partir de `main` 8e7bec6. **Sem push, sem deploy, sem migração em produção.**
Regras do dono: no máximo 2 subagentes por vez, Sonnet ou Haiku, sem Opus, cuidando do limite de 5 h.

As 18 melhorias têm núcleo implementado e testado **só localmente** (N1). Não são a especificação completa e
nada foi homologado com provedor real nem em staging. Detalhe por item em `MATRIZ_FUNCIONAL.md`.
O verificador de tela (`bash tests/ui/ci.sh`, Supabase falso) abre as telas da 3.0 e passou; o envio dos
formulários novos ainda não é exercitado.

## Antes de publicar
1. Backup restaurado e staging (o prompt exige; nenhum existe).
2. Aplicar **0026–0040** junto com o código. Sem a 0027 toda mudança de anúncio fica bloqueada, inclusive
   pausar; sem a 0026 a pausa de emergência não existe.
3. Conferir os efeitos da 0027 (importação refaz só 7 dias; dias antigos do mês contam verba cheia) e da 0031
   (gerente não aprova abaixo do piso; rascunhos aprovados por ele precisam de nova aprovação).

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
