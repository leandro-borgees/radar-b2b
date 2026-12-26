import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { publicMaterial } from "@/modules/materials/capture";
import { getSite, privacyUrl } from "@/modules/site/data";
import { ViewBeacon } from "../../campanha/[page]/view-beacon";
import { CaptureForm } from "./form";

export default async function MaterialPage({ params }: { params: Promise<{ slug: string; material: string }> }) {
  const { slug, material } = await params;
  const { db, ws, name, brand } = await getSite(slug);
  const data = await publicMaterial(db, ws, material);
  if (!data) notFound();
  return (
    <>
      <h1 className="max-w-3xl text-4xl font-black leading-tight">{data.title}</h1>
      <p className="mt-4 max-w-2xl text-lg">{data.content.intro}</p>
      <h2 className="mt-8 text-2xl font-black">O que você vai encontrar</h2>
      <ul className="mt-2 list-disc pl-5">{data.content.sections.map((s) => <li key={s.heading}>{s.heading}</li>)}</ul>
      <section className="mt-8 max-w-xl">
        <h2 className="mb-4 text-2xl font-black">Receber o material</h2>
        <CaptureForm slug={slug} material={data.slug} company={name} idempotencyKey={randomUUID()} privacyUrl={privacyUrl(brand.privacy_url)} />
      </section>
      <ViewBeacon slug={slug} material={data.slug} />
    </>
  );
}
