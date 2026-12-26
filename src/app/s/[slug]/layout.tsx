/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { catalogUrl, getSite, privacyUrl } from "@/modules/site/data";
import { parseWebchat } from "@/modules/attendance/webchat";
import { Tracking } from "./tracking";
import { Webchat } from "./webchat";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { name, brand } = await getSite((await params).slug);
  return { title: { default: name, template: `%s | ${name}` }, description: brand.tagline ?? `Brindes personalizados: ${name}` };
}

export default async function SiteLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { db, ws, brand, categories, base, name } = await getSite((await params).slug);
  const { data: settings } = await db.from("radar_settings").select("channels").eq("workspace_id", ws.id).maybeSingle();
  const chat = parseWebchat(settings?.channels).enabled;
  const color = /^#[0-9a-f]{6}$/i.test(brand.color ?? "") ? brand.color! : "#1f4d3f";
  return (
    <div style={{ "--brand": color } as React.CSSProperties} className="min-h-screen bg-[#f4f1ea] text-stone-900">
      <Tracking />
      <header className="border-b-4 border-[var(--brand)] bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <Link href={base || "/"} className="text-xl font-black">
            {brand.logo_path ? <img src={catalogUrl(brand.logo_path)} alt={name} className="h-10 w-auto" /> : name}
          </Link>
          <Link href={`${base}/cotar`} className="border-2 border-stone-900 px-3 py-2 text-sm font-semibold">Pedir cotação</Link>
        </div>
        {!!categories.length && (
          <nav aria-label="Categorias" className="mx-auto flex max-w-5xl gap-5 overflow-x-auto px-4 pb-2 text-sm">
            {categories.map((c) => <Link key={c.id} href={`${base}/categoria/${c.slug}`} className="whitespace-nowrap underline-offset-4 hover:underline">{c.name}</Link>)}
          </nav>
        )}
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      <footer className={`border-t-2 border-stone-900 px-4 py-6 text-center text-sm ${chat ? "pb-20" : ""}`}>{name}</footer>
      {chat && <Webchat slug={ws.slug as string} name={name} privacyUrl={privacyUrl(brand.privacy_url)} />}
    </div>
  );
}
