/* eslint-disable @next/next/no-img-element */
import { notFound } from "next/navigation";
import { Flash } from "@/components/ui";
import { sha256 } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";

export const metadata = { title: "Aprovação de arte", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default async function ArtApproval({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { token } = await params;
  const db = adminClient();
  const { data: art } = await db.from("art_versions").select("version,status,storage_path,token_expires_at").eq("token_hash", sha256(token)).maybeSingle();
  if (!art) notFound();
  if (!art.token_expires_at || new Date(art.token_expires_at) <= new Date() || art.status === "superseded") {
    return <main className="mx-auto max-w-lg p-6">Este link expirou ou a arte foi substituída. Peça um novo ao seu atendimento.</main>;
  }
  const { data: signed, error } = await db.storage.from("private-files").createSignedUrl(art.storage_path, 300);
  if (error) throw new Error(error.message);
  return (
    <main className="mx-auto max-w-2xl p-4 sm:p-8">
      <Flash params={await searchParams} />
      <h1 className="mb-4 text-2xl font-bold">Arte, versão {art.version}</h1>
      {art.storage_path.endsWith(".pdf")
        ? <a className="underline" href={signed.signedUrl} target="_blank" rel="noopener noreferrer">Abrir o PDF da arte</a>
        : <img src={signed.signedUrl} alt={`Arte versão ${art.version}`} className="max-h-[70vh] w-full border border-stone-300 object-contain" />}
      {art.status === "pending" ? (
        <form action="/api/public/art" method="post" className="mt-6 space-y-3">
          <input type="hidden" name="token" value={token} />
          <label className="block">Seu nome<input className="w-full border border-stone-400 bg-white px-3 py-2" name="name" required minLength={2} maxLength={120} /></label>
          <label className="block">Comentário (obrigatório para pedir ajuste)<textarea className="w-full border border-stone-400 bg-white px-3 py-2" name="comment" rows={3} maxLength={1000} /></label>
          <div className="flex flex-wrap gap-3">
            <button name="decision" value="approved" className="bg-emerald-800 px-4 py-3 font-semibold text-white">Aprovar arte</button>
            <button name="decision" value="changes_requested" className="border border-stone-500 px-4 py-3">Pedir ajuste</button>
          </div>
        </form>
      ) : <p className="mt-6 bg-stone-100 p-3">{art.status === "approved" ? "Arte aprovada." : "Ajuste solicitado."}</p>}
    </main>
  );
}
