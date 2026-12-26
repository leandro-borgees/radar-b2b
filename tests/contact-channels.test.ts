import { describe, expect, it } from "vitest";
import { messageFact, outreachFact, summarize, type Fact } from "@/modules/marketing/contact-channels";

const at = (day: number) => `2027-03-${String(day).padStart(2, "0")}T12:00:00.000Z`;
const mail = (status: string, opportunity: string, context: object = {}) =>
  outreachFact({ channel: "email", status, context: context as Record<string, unknown>, opportunity_id: opportunity, created_at: at(2), occurred_at: null });

describe("métricas por canal de contato", () => {
  it("simulação não conta como envio nem leva cotação ou venda", () => {
    const facts = [
      mail("draft", "a", { simulated_at: at(2) }),
      messageFact({ direction: "out", status: "recorded", created_at: at(2) }, "5511999990000", "a")!,
      mail("replied", "b", { delivered_at: at(2), replied_at: at(3) }),
      mail("bounced", "c"),
      mail("failed", "d", { delivery: "uncertain" }),
    ] as Fact[];
    const dates = new Map(["a", "b", "c", "d"].map((id) => [id, at(5)]));
    const [email, whatsapp] = summarize(facts, { quoted: dates, won: new Map([["a", at(5)], ["b", at(1)]]), costs: new Map([["email", 5000]]) });
    expect(email).toMatchObject({ prepared: 4, simulated: 1, sent: 1, delivered: 1, failed: 1, uncertain: 1, contacted: 1, replied: 1, quoted: 1, won: 0, monthlyCostCents: 5000 });
    expect(whatsapp).toMatchObject({ prepared: 1, simulated: 1, sent: 0, contacted: 0, quoted: 0, won: 0, monthlyCostCents: null });
  });
  it("chat do site e e-mail recebido ficam no canal certo", () => {
    expect(messageFact({ direction: "in", status: "received", created_at: at(1) }, "web:x", "a")).toMatchObject({ channel: "webchat", state: "inbound" });
    expect(messageFact({ direction: "in", status: "received", created_at: at(1) }, "mail:x", "a")).toMatchObject({ channel: "email", state: "inbound" });
    expect(messageFact({ direction: "out", status: "received", created_at: at(1) }, "web:x", "a")).toBeNull();
  });
});
