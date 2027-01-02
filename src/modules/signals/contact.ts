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
