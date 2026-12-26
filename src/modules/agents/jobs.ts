import type { ModuleJobs } from "@/lib/jobs";
import { aiDeps } from "@/modules/ai/service";
import { HANDLERS } from "./handlers";
import { executeTask, scheduleAgents, type Deps } from "./runtime";

export const deps: Deps = { handlers: HANDLERS, ai: (workspaceId, o) => aiDeps(workspaceId, o) };

export const jobs: ModuleJobs = {
  handlers: {
    "agent.run": async (job, db, hardDeadline) => { await executeTask(db, String(job.payload.taskId), deps, hardDeadline); },
  },
  schedule: (db) => scheduleAgents(db, HANDLERS),
};
