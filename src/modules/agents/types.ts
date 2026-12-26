/** Contrato entre o runtime e as frentes. Sem dependências de banco: pode ser importado em testes. */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

/**
 * read: só consulta. draft: cria sugestões/rascunhos (sempre permitido).
 * write: altera registros do CRM (autonomia "execute" ou pedido direto do operador).
 * external: efeito fora do Radar; além de "execute", exige aprovação consumida ou política explícita do
 * proprietário (ex.: resposta automática do WhatsApp em radar_settings.channels.attendance).
 */
export type Effect = "read" | "draft" | "write" | "external";
export type ToolDef = { name: string; label: string; effect: Effect };

export type Evidence = { label: string; url?: string | null; detail?: string | null };
export type AgentResult = {
  /** Resumo verificável para o operador. Nunca raciocínio interno do modelo. */
  summary: string;
  output?: Record<string, unknown>;
  evidence?: Evidence[];
  /** Preenchido quando uma pessoa precisa decidir ou completar algo. */
  needsHuman?: string;
  needsApproval?: boolean;
  /** Num ciclo, só um resultado bloqueante segura as etapas seguintes; o resto vira aviso. */
  blocking?: boolean;
};

export type AgentContext = {
  db: SupabaseClient;
  workspaceId: string;
  workspace: { id: string; name: string; timezone: string; commercial_rules: Record<string, unknown> };
  taskId: string;
  settings: Record<string, unknown> | null;
  autonomy: "suggest" | "draft" | "execute";
  manual: boolean;
  /** Toda leitura/escrita relevante passa por aqui: allowlist, cancelamento, prazo e registro. */
  tool<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** IA com saída validada. `data` é texto não confiável. Sem chave/limite/erro devolve `error`: use regras. */
  ai<T>(purpose: string, system: string, data: string, schema: z.ZodType<T>): Promise<{ data: T; model?: string | null } | { error: string }>;
  memory: {
    get<T>(key: string): Promise<T | null>;
    set(key: string, value: unknown, source: string): Promise<void>;
  };
  /** Cria tarefa para outro agente (idempotente pela chave). */
  handoff(task: { agent: string; kind: string; title: string; input?: Record<string, unknown>; dedupeKey?: string }): Promise<void>;
  requestApproval(a: {
    actionKind: string; subject: string; title: string; content: Record<string, unknown>;
    amountCents?: number | null; ttlHours?: number;
  }): Promise<string>;
};

export type AgentHandler = {
  agent: string;
  kind: string;
  /** Título usado em execução agendada ou manual. */
  title: string;
  /** Pode ser disparado sem entrada (agenda e botão "Executar agora"). */
  standalone?: boolean;
  /** Prazo mínimo quando a etapa depende de chamada longa; vale mesmo com tempo limite menor no agente. */
  minSeconds?: number;
  run(ctx: AgentContext, input: Record<string, unknown>): Promise<AgentResult>;
};
