/**
 * Fluxo de "evidência pendente" (pedido do dono, 03/01/2027, seção 2): preserva um achado real
 * observado no fluxo assistido cuja URL original não pôde ser capturada, sem tratá-lo como lead
 * pronto. Testado sobre o banco real das migrações (inclui a 0065, que acrescenta o status).
 */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { recordPendingEvidence } from "@/modules/signals/linkedin-discovery";
import { acceptSignal, completeEvidence } from "@/modules/signals/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
}, 60_000);

describe("evidência pendente", () => {
  it("registra um achado sem URL como evidence_pending, preservando empresa/ocasião/termo/motivo no histórico", async () => {
    const { ws, user } = await seedWorkspace(pg, "evidencia-1");
    const result = await recordPendingEvidence({ db, workspaceId: ws, userId: user }, {
      kind: "endomarketing", companyName: "TATÁ Sushi", description: "Kit de boas-vindas para novos colaboradores",
      evidence: "Carta de boas-vindas, caneta e chocolate personalizados, descrito por RH da empresa",
      searchTerm: "kits de boas-vindas para novos colaboradores", discoveredOn: "2027-01-03",
      reason: "Toast \"Ver publicação\" não navegou após copiar o link (falha já conhecida)",
      authorHint: "Jéssica Souza, Analista de RH — 2º grau",
    });
    expect(result.added).toBe(1);
    expect(result.flagged).toBe(true);
    const row = await db.from("signals").select("status,company_name,source_url,history").eq("workspace_id", ws).eq("id", result.id!).single();
    expect(row.data!.status).toBe("evidence_pending");
    expect(row.data!.company_name).toBe("TATÁ Sushi");
    expect(row.data!.source_url).toBeNull();
    const history = row.data!.history as { action: string; note?: string }[];
    const note = history.find((h) => h.action === "evidence_pending")?.note ?? "";
    expect(note).toContain("kits de boas-vindas para novos colaboradores");
    expect(note).toContain("2027-01-03");
    expect(note).toContain("Jéssica Souza");
  });

  it("não pode ser aceito no CRM enquanto estiver com evidência pendente", async () => {
    const { ws, user } = await seedWorkspace(pg, "evidencia-2");
    const result = await recordPendingEvidence({ db, workspaceId: ws, userId: user }, {
      kind: "endomarketing", companyName: "Pontosat Internet", description: "Presente de fim de ano aos colaboradores",
      searchTerm: "presenteamos nossos colaboradores", discoveredOn: "2027-01-03", reason: "Link não capturado",
    });
    const workspace = await db.from("workspaces").select("id,timezone,commercial_rules").eq("id", ws).single();
    const outcome = await acceptSignal(db, workspace.data!, user, result.id!);
    expect(outcome.status).toBe("gone");
  });

  it("completeEvidence anexa a URL real e devolve o sinal para needs_review, de onde pode ser aceito normalmente", async () => {
    const { ws, user } = await seedWorkspace(pg, "evidencia-3");
    const result = await recordPendingEvidence({ db, workspaceId: ws, userId: user }, {
      kind: "endomarketing", companyName: "Tinbol Tintas", description: "Presente de fim de ano, reconhecimento por tempo de casa",
      searchTerm: "presenteamos nossos colaboradores", discoveredOn: "2027-01-03", reason: "Link não capturado",
    });
    const completed = await completeEvidence(db, ws, result.id!, user, "https://www.linkedin.com/posts/exemplo-real-encontrado-depois");
    expect(completed).toBe(true);
    const row = await db.from("signals").select("status,source_url").eq("workspace_id", ws).eq("id", result.id!).single();
    expect(row.data!.status).toBe("needs_review");
    expect(row.data!.source_url).toBe("https://www.linkedin.com/posts/exemplo-real-encontrado-depois");
  });

  it("completeEvidence não faz nada se o sinal já não estiver com evidência pendente", async () => {
    const { ws, user } = await seedWorkspace(pg, "evidencia-4");
    const result = await recordPendingEvidence({ db, workspaceId: ws, userId: user }, {
      kind: "endomarketing", companyName: "Empresa X", description: "Descrição",
      searchTerm: "termo", discoveredOn: "2027-01-03", reason: "Motivo",
    });
    await completeEvidence(db, ws, result.id!, user, "https://exemplo.invalid/post-1");
    const second = await completeEvidence(db, ws, result.id!, user, "https://exemplo.invalid/post-2");
    expect(second).toBe(false);
  });
});
