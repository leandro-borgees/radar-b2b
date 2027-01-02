"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { createClient } from "@supabase/supabase-js";
import { buttonCls, Field, inputCls } from "@/components/ui";
import { canvasSize, logoBox, MOCKUP_STAMP, MOCKUP_WARNING } from "@/modules/sales/mockup";
import { prepareMockupUpload, saveMockup } from "../mockup-actions";

type Product = { id: string; name: string; photos: { path: string; url: string }[] };

/** Desenha foto, logo e o selo nos próprios pixels: o arquivo salvo é o que aparece aqui. */
function draw(canvas: HTMLCanvasElement, photo: ImageBitmap, logo: ImageBitmap, at: { x: number; y: number; size: number }) {
  const { width, height } = canvasSize(photo.width, photo.height);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(photo, 0, 0, width, height);
  const box = logoBox({ width, height }, logo, at);
  ctx.drawImage(logo, box.x, box.y, box.width, box.height);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 8);
  ctx.font = `bold ${Math.round(width / 9)}px sans-serif`;
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = Math.max(1, width / 500);
  ctx.fillText(MOCKUP_STAMP, 0, 0);
  ctx.strokeText(MOCKUP_STAMP, 0, 0);
  ctx.restore();

  const band = Math.max(28, Math.round(height * 0.07));
  ctx.fillStyle = "rgba(0,0,0,0.75)";
  ctx.fillRect(0, height - band, width, band);
  ctx.fillStyle = "#fff";
  ctx.font = `${Math.round(Math.min(band * 0.45, width / 40))}px sans-serif`;
  ctx.fillText(MOCKUP_WARNING, width / 2, height - band / 2, width - 16);
}

export function MockupForm({ quoteId, products }: { quoteId: string; products: Product[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [productId, setProductId] = useState("");
  const [photoPath, setPhotoPath] = useState("");
  const [photo, setPhoto] = useState<ImageBitmap | null>(null);
  const [logo, setLogo] = useState<ImageBitmap | null>(null);
  const [at, setAt] = useState({ x: 50, y: 50, size: 25 });
  const [rights, setRights] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const product = products.find((p) => p.id === productId);
  const url = product?.photos.find((p) => p.path === photoPath)?.url;

  useEffect(() => {
    if (!url) return;
    let stale = false;
    // Via blob para o canvas não ficar bloqueado por origem cruzada.
    fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject())).then((b) => createImageBitmap(b))
      .then((image) => { if (!stale) setPhoto(image); })
      .catch(() => { if (!stale) setError("Não foi possível carregar a foto."); });
    return () => { stale = true; };
  }, [url]);
  useEffect(() => {
    if (canvas.current && photo && logo) draw(canvas.current, photo, logo, at);
  }, [photo, logo, at]);

  const ready = !!url && !!photo && !!logo;

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!ready || !rights) return;
    setError("");
    start(async () => {
      const blob = await new Promise<Blob | null>((resolve) => canvas.current!.toBlob(resolve, "image/jpeg", 0.9));
      if (!blob) return setError("Não foi possível gerar a imagem.");
      const meta = new FormData();
      meta.set("quote_id", quoteId);
      meta.set("type", blob.type);
      meta.set("size", String(blob.size));
      const prepared = await prepareMockupUpload(meta);
      if ("error" in prepared) return setError(prepared.error);
      const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } }).storage.from("private-files");
      const sent = await storage.uploadToSignedUrl(prepared.path, prepared.token, blob, { contentType: blob.type });
      if (sent.error) return setError("Não foi possível enviar a imagem. Tente de novo.");
      const data = new FormData();
      for (const [k, v] of Object.entries({ quote_id: quoteId, path: prepared.path, product_id: productId, photo: photoPath, rights: "true", rights_note: note })) data.set(k, v);
      await saveMockup(data);
    });
  }

  return (
    <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
      <Field label="Produto (com foto real)">
        <select className={inputCls} required value={productId} onChange={(e) => {
          setProductId(e.target.value);
          setPhotoPath(products.find((p) => p.id === e.target.value)?.photos[0]?.path ?? "");
          setPhoto(null);
        }}>
          <option value="">Escolha</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <Field label="Foto">
        <select className={inputCls} required value={photoPath} onChange={(e) => { setPhotoPath(e.target.value); setPhoto(null); }}>
          {product?.photos.map((p, i) => <option key={p.path} value={p.path}>Foto {i + 1}</option>)}
        </select>
      </Field>
      <Field label="Logo do cliente (PNG com fundo transparente fica melhor)">
        <input type="file" required accept="image/png,image/jpeg,image/webp" className="w-full min-w-0" onChange={(e) => {
          const file = e.target.files?.[0];
          setLogo(null);
          if (file) createImageBitmap(file).then(setLogo).catch(() => setError("Não foi possível ler o logo."));
        }} />
      </Field>
      <div>
        {([["x", "Posição horizontal", 0, 100], ["y", "Posição vertical", 0, 100], ["size", "Tamanho", 5, 80]] as const).map(([k, label, min, max]) => (
          <Field key={k} label={label}>
            <input className="w-full" type="range" min={min} max={max} value={at[k]} onChange={(e) => setAt({ ...at, [k]: Number(e.target.value) })} />
          </Field>
        ))}
      </div>
      <canvas ref={canvas} role="img" aria-label="Prévia da simulação" className={`h-auto w-full rounded border sm:col-span-2 ${ready ? "" : "hidden"}`} />
      <label className="text-sm sm:col-span-2">
        <input type="checkbox" required checked={rights} onChange={(e) => setRights(e.target.checked)} /> Tenho autorização para usar esta marca nesta simulação
      </label>
      <Field label="Quem autorizou e como"><input className={inputCls} required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="self-end"><button className={buttonCls} disabled={!ready || !rights || pending}>{pending ? "Salvando…" : "Salvar simulação"}</button></div>
      {error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{error}</p>}
    </form>
  );
}
