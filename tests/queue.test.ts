import { describe, expect, it } from "vitest";
import { buildQueue, type QueueRow } from "@/modules/crm/queue";

const row = (id: string, o: Partial<QueueRow> & { phone?: string; starts?: string; optedOut?: boolean } = {}): QueueRow => ({
  id, company_id: id, owner_id: null, next_action_at: null,
  companies: { name: id, city: null, state: null, domain: null, contacts: o.phone
    ? [{ id: "c", phone: o.phone, email: null, whatsapp_permission: o.optedOut ? "opted_out" : "unknown" }] : [] },
  events: { id: "e", name: "Feira", starts_on: o.starts ?? "2027-06-01", approach_text: null }, ...o,
});
const now = new Date("2027-01-01T12:00:00Z");
const ids = (rows: QueueRow[], contact: "com" | "sem" | "todos" = "todos") => buildQueue(rows, { contact, owner: "todas" }, "u", now).map((r) => r.id);

describe("fila de contato", () => {
  it("retorno vencido, depois com contato, depois feira mais próxima", () => {
    expect(ids([row("sem"), row("tarde", { phone: "55", starts: "2027-09-01" }), row("cedo", { phone: "55", starts: "2027-03-01" }),
      row("retorno", { next_action_at: "2026-12-30T00:00:00Z" }), row("futuro", { next_action_at: "2027-02-01T00:00:00Z" })]))
      .toEqual(["retorno", "cedo", "tarde", "sem"]);
  });
  it("descadastrado não conta como contato", () => {
    expect(ids([row("x", { phone: "55", optedOut: true })], "com")).toEqual([]);
  });
});
