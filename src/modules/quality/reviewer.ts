import "server-only";
import { aiDeps } from "@/modules/ai/service";
import { semanticReview } from "./semantic";

/** Revisor com o cliente de IA e o limite mensal da empresa. Sem chave, responde "não configurada". */
export const contentReview = (workspaceId: string) => semanticReview(aiDeps(workspaceId, { tier: "economy", agent: "fiscal" }));
