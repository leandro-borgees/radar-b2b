/** Reúne os executores de todas as frentes. Cada frente edita só o seu agent.ts. */
import { agents as attendance } from "@/modules/attendance/agent";
import { agents as cadence } from "@/modules/cadence/agent";
import { agents as director } from "@/modules/director/agent";
import { agents as contacts } from "@/modules/contacts/agent";
import { agents as intel } from "@/modules/intel/agent";
import { agents as learning } from "@/modules/learning/agent";
import { agents as marketing } from "@/modules/marketing/agent";
import { agents as partnerships } from "@/modules/partnerships/agent";
import { agents as retention } from "@/modules/retention/agent";
import { agents as studio } from "@/modules/studio/agent";
import { agents as tenders } from "@/modules/tenders/agent";
import { processHandlers } from "@/modules/processes/agent";
import { agents as scoring } from "@/modules/scoring/agent";
import { agents as skills } from "@/modules/skills/agent";
import { agents as core } from "./core";
import { agents as cycle } from "./cycle";
import type { AgentHandler } from "./types";

const BASE: AgentHandler[] = [...core, ...cycle, ...scoring, ...intel, ...contacts, ...cadence, ...attendance, ...marketing,
  ...studio, ...partnerships, ...retention, ...tenders, ...learning, ...skills, ...director];
export const HANDLERS: AgentHandler[] = [...BASE, ...processHandlers(BASE)];
