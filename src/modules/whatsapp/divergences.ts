/** Onde o CRM e o WhatsApp contam histórias diferentes. */
export type DivergenceInput = {
  conversationStatus: string; lastInboundAt: string | null; hasContact: boolean; phoneMatches: boolean;
  optedOut: boolean; activeSequences: number; assigneeId: string | null;
  opportunity: null | { stageName: string; stageKind: string; ownerId: string | null };
};
export function divergences(d: DivergenceInput): string[] {
  const out: string[] = [];
  const o = d.opportunity;
  if (!d.hasContact) out.push("Conversa sem contato no CRM");
  else if (!d.phoneMatches) out.push("Telefone da conversa difere do cadastro");
  if (d.lastInboundAt && !o) out.push("Contato escreveu e não há oportunidade");
  if (o && d.lastInboundAt && o.stageName === "Oportunidade") out.push("Contato respondeu, mas o funil não avançou");
  if (o && (o.stageKind === "won" || o.stageKind === "lost") && d.conversationStatus !== "closed") out.push("Oportunidade encerrada com conversa aberta");
  if (o && o.stageKind === "open" && d.conversationStatus === "closed") out.push("Conversa fechada com oportunidade aberta");
  if (d.optedOut && d.activeSequences > 0) out.push("Descadastrado com sequência ativa");
  if (o?.ownerId && d.assigneeId && o.ownerId !== d.assigneeId) out.push("Responsável diferente no CRM e na conversa");
  return out;
}
