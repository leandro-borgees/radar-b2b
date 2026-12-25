import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/lib/jobs";
import { jobs, PNCP_KIND } from "@/modules/signals/pncp-jobs";

const job = (payload: Record<string, unknown>): Job =>
  ({ id: "j", workspace_id: "w", kind: PNCP_KIND, payload, attempts: 1, max_attempts: 5 });
const run = async (payload: Record<string, unknown>) => {
  const queued: Record<string, unknown>[] = [];
  const db = { from: () => ({ upsert: async (row: Record<string, unknown>) => { queued.push(row); return { error: null }; } }) };
  await jobs.handlers[PNCP_KIND](job(payload), db as unknown as SupabaseClient);
  return queued;
};

describe("job do PNCP", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("enfileira a continuação do ponto em que o limite parou", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 429 }));
    const [next] = await run({ day: "2026-12-25", step: 2, cursor: { modality: 1, page: 3 } });
    expect(next).toMatchObject({
      dedupe_key: "pncp:w:2026-12-25:3", payload: { step: 3, cursor: { modality: 1, page: 3 } },
    });
  });
  it("não enfileira nada quando termina", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    expect(await run({ day: "2026-12-25", step: 9, cursor: { modality: 3, page: 1 } })).toEqual([]);
  });
});
