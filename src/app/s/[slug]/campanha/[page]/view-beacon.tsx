"use client";
import { useEffect } from "react";

/** Conta a visita só quando um navegador de verdade abre a página (robôs e prefetch ficam de fora). */
export function ViewBeacon({ slug, page, material }: { slug: string; page?: string; material?: string }) {
  useEffect(() => {
    const body = new FormData();
    body.set("slug", slug);
    if (page) body.set("page", page);
    if (material) body.set("material", material);
    void fetch("/api/public/page-view", { method: "POST", body, keepalive: true }).catch(() => {});
  }, [slug, page, material]);
  return null;
}
