/** "AAAA-MM-DDTHH:mm" no fuso da operação para instante UTC. */
export function zonedToUtc(local: string, timeZone: string): Date {
  const guess = new Date(`${local}:00Z`);
  const shown = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" }).format(guess);
  return new Date(guess.getTime() - (new Date(`${shown.replace(" ", "T")}Z`).getTime() - guess.getTime()));
}
