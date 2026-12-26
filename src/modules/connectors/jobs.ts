/** Sincronização periódica (só leitura) das conexões Google com algum recurso selecionado. */
import { enqueue, type ModuleJobs } from "@/lib/jobs";
import { env } from "@/lib/env";
import { getConnector, missingTable, syncConnector } from "./service";

export const clientFromEnv = () => ({ clientId: env("GOOGLE_OAUTH_CLIENT_ID"), clientSecret: env("GOOGLE_OAUTH_CLIENT_SECRET") });

export const jobs: ModuleJobs = {
  handlers: {
    "connector.sync": async (job, db) => {
      const conn = await getConnector(db, job.workspace_id!, String(job.payload.connectionId));
      if (!conn || conn.status !== "connected") return;
      const { errors } = await syncConnector(db, conn, { fetch, client: clientFromEnv() });
      if (errors.length) throw new Error(errors[0]);
    },
  },
  schedule: async (db) => {
    const { data, error } = await db.from("connector_resources").select("workspace_id,connection_id").limit(1000);
    if (error) {
      if (missingTable(error)) return;
      throw new Error(error.message);
    }
    const hour = new Date().toISOString().slice(0, 13);
    for (const [id, ws] of new Map((data as { connection_id: string; workspace_id: string }[]).map((r) => [r.connection_id, r.workspace_id]))) {
      await enqueue(db, { workspaceId: ws, kind: "connector.sync", payload: { connectionId: id }, dedupeKey: `connector:${id}:${hour}` });
    }
  },
};
