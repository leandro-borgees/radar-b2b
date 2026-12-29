import { describe, expect, it, vi } from "vitest";
import { runPool } from "@/worker/pool";

type J = { id: string; group: string; ms: number; fail?: boolean };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function drive(queue: J[], lanes = 3, extra: { deadline?: number; now?: () => number } = {}) {
  const log: string[] = [], released: string[] = [];
  const pool = runPool<J>({
    lanes, maxJobs: 25, deadline: extra.deadline ?? Infinity, now: extra.now,
    claim: async () => queue.shift(),
    group: (j) => j.group,
    run: async (j) => { log.push(`+${j.id}`); await wait(j.ms); log.push(`-${j.id}`); if (j.fail) throw new Error("x"); },
    release: async (j) => { released.push(j.id); },
  });
  return { log, released, pool };
}

describe("fila do worker", () => {
  it("independentes rodam juntos; o mesmo grupo espera em ordem", async () => {
    const { log, pool } = await drive([{ id: "a", group: "g", ms: 20 }, { id: "b", group: "h", ms: 5 }, { id: "c", group: "g", ms: 1 }]);
    await pool;
    expect(log.indexOf("+b")).toBeLessThan(log.indexOf("-a"));
    expect(log.indexOf("+c")).toBeGreaterThan(log.indexOf("-a"));
  });

  it("uma raia só mantém o comportamento em série", async () => {
    const { log, pool } = await drive([{ id: "a", group: "g", ms: 5 }, { id: "b", group: "h", ms: 1 }], 1);
    await pool;
    expect(log).toEqual(["+a", "-a", "+b", "-b"]);
  });

  it("quem esperava e perdeu o prazo é devolvido, não executado", async () => {
    let clock = 0;
    const queue: J[] = [{ id: "a", group: "g", ms: 5 }, { id: "b", group: "g", ms: 1 }];
    const { log, released, pool } = await drive(queue, 2, { deadline: 10, now: () => clock });
    await vi.waitFor(() => expect(queue).toHaveLength(0));
    clock = 20;
    await pool;
    expect(log).toEqual(["+a", "-a"]);
    expect(released).toEqual(["b"]);
  });

  it("quem perdeu o lease enquanto esperava não executa", async () => {
    const queue: J[] = [{ id: "a", group: "g", ms: 5 }, { id: "b", group: "g", ms: 1 }];
    const ran: string[] = [];
    await runPool<J>({ lanes: 2, maxJobs: 25, deadline: Infinity, claim: async () => queue.shift(), group: (j) => j.group,
      run: async (j) => { ran.push(j.id); await wait(j.ms); }, release: async () => {}, renew: async () => false });
    expect(ran).toEqual(["a"]);
  });

  it("erro de um job não impede o próximo do grupo e é propagado no fim", async () => {
    const { log, pool } = await drive([{ id: "a", group: "g", ms: 5, fail: true }, { id: "b", group: "g", ms: 1 }], 2);
    await expect(pool).rejects.toThrow("x");
    expect(log).toContain("-b");
  });
});
