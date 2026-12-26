import type { ModuleJobs } from "@/lib/jobs";
import { scheduleProcesses } from "./service";

/** Sem executor próprio: as etapas são "agent.run". Aqui só os gatilhos e as pendências. */
export const jobs: ModuleJobs = { handlers: {}, schedule: (db) => scheduleProcesses(db) };
