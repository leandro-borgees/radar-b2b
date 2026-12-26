/** A cada ciclo, leva mudanças do calendário aos planos (idempotente; sem plano, não faz nada). */
import type { ModuleJobs } from "@/lib/jobs";
import { missingTable, syncPlans } from "./service";

export const jobs: ModuleJobs = {
  handlers: {},
  schedule: async (db) => {
    const { data, error } = await db.from("seasonal_plans").select("workspace_id").neq("status", "cancelled").limit(1000);
    if (error) {
      if (missingTable(error)) return;
      throw new Error(error.message);
    }
    for (const ws of new Set((data as { workspace_id: string }[]).map((r) => r.workspace_id))) {
      // Uma operação com problema não impede as outras.
      await syncPlans(db, ws).catch((e) => console.error("campanhas sazonais", ws, e instanceof Error ? e.message : e));
    }
  },
};
