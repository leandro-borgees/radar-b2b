import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { getConnection, getToken, graph } from "@/modules/whatsapp/meta";

/** Baixa o anexo recebido direto da Meta; nada é armazenado e o token não sai do servidor. */
export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { messageId } = await params;
  const { data } = await supabase.from("messages").select("media")
    .eq("workspace_id", workspace.id).eq("id", messageId).eq("direction", "in").maybeSingle();
  const media = data?.media as { id?: string; mime?: string; filename?: string } | null;
  if (!media?.id) return new Response("Anexo não encontrado", { status: 404 });

  const admin = adminClient();
  const connection = await getConnection(admin, workspace.id);
  const token = connection?.status === "connected" ? await getToken(admin, connection.id) : null;
  if (!token) return new Response("WhatsApp desconectado", { status: 409 });
  try {
    const { url } = await graph<{ url: string }>(token, encodeURIComponent(media.id));
    const host = new URL(url);
    // O token só segue para domínios da Meta.
    if (host.protocol !== "https:" || !/(^|\.)(fbsbx\.com|facebook\.com|whatsapp\.net|fbcdn\.net)$/.test(host.hostname)) {
      return new Response("Endereço de mídia inesperado", { status: 502 });
    }
    const file = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    if (!file.ok) return new Response("Não foi possível baixar", { status: 502 });
    return new Response(file.body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(media.filename ?? "anexo")}`,
        "x-content-type-options": "nosniff", "cache-control": "no-store",
      },
    });
  } catch {
    return new Response("Não foi possível baixar", { status: 502 });
  }
}
