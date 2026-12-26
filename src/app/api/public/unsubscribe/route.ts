import { adminClient } from "@/lib/supabase/admin";
import { readToken, unsubscribe } from "@/modules/cadence/send";

const page = (body: string, status = 200) => new Response(
  `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Descadastro</title>
<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem">${body}</body></html>`,
  { status, headers: { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer", "content-security-policy": "frame-ancestors 'none'" } });
const invalid = () => page("<p>Link inválido.</p>", 400);
const token = (request: Request) => new URL(request.url).searchParams.get("t") ?? "";

/** Abrir o link só pergunta: antivírus e prévias de e-mail visitam links sozinhos. */
export async function GET(request: Request) {
  if (!readToken(token(request))) return invalid();
  return page(`<h1>Descadastro</h1><p>Confirme para não receber mais mensagens.</p><form method="post"><button>Não quero mais receber</button></form>`);
}

/** Botão da página e descadastro em um clique (RFC 8058). */
export async function POST(request: Request) {
  try {
    return (await unsubscribe(adminClient(), token(request))) ? page("<p>Pronto. Você não receberá mais mensagens.</p>") : invalid();
  } catch (e) {
    console.error(e);
    return page("<p>Não foi possível concluir agora. Tente novamente.</p>", 500);
  }
}
