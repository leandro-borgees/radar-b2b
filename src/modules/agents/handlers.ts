/** Reúne os executores de todas as frentes. Cada frente edita só o seu agent.ts. */
import { agents as attendance } from "@/modules/attendance/agent";
import { agents as cadence } from "@/modules/cadence/agent";
import { agents as contacts } from "@/modules/contacts/agent";
import { agents as intel } from "@/modules/intel/agent";
import { agents as learning } from "@/modules/learning/agent";
import { agents as marketing } from "@/modules/marketing/agent";
import { agents as partnerships } from "@/modules/partnerships/agent";
import { agents as retention } from "@/modules/retention/agent";
import { agents as studio } from "@/modules/studio/agent";
import { agents as tenders } from "@/modules/tenders/agent";
import { agents as core } from "./core";
import type { AgentHandler } from "./types";

export const HANDLERS: AgentHandler[] = [...core, ...intel, ...contacts, ...cadence, ...attendance, ...marketing,
  ...studio, ...partnerships, ...retention, ...tenders, ...learning];
