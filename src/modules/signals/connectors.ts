/**
 * Conector: busca em uma fonte e devolve candidatos normalizados.
 * Quem grava é saveSignals; o conector não toca no banco.
 */
import { candidateSchema, type Candidate } from "./signal";

export type Connector<Input> = {
  id: string;
  name: string;
  collect(input: Input): Promise<Candidate[]>;
};

export const manualConnector: Connector<Record<string, unknown>> = {
  id: "manual",
  name: "Cadastro manual",
  async collect(input) {
    return [candidateSchema.parse({ ...input, sourceName: String(input.sourceName ?? "").trim() || "Cadastro manual" })];
  },
};
