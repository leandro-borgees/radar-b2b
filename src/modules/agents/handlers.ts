/** Reúne os executores de todas as frentes. Cada frente edita só o seu agent.ts. */
import { agents as cadence } from "@/modules/cadence/agent";
import { agents as contacts } from "@/modules/contacts/agent";
import { agents as intel } from "@/modules/intel/agent";
import { agents as marketing } from "@/modules/marketing/agent";
import { agents as scoring } from "@/modules/scoring/agent";
import { agents as core } from "./core";
import { agents as cycle } from "./cycle";
import type { AgentHandler } from "./types";

export const HANDLERS: AgentHandler[] = [...core, ...cycle, ...scoring, ...intel, ...contacts, ...cadence, ...marketing];
