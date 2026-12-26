"use client";
import { useEffect } from "react";

/** Conta a visita só quando um navegador de verdade abre a página (robôs e prefetch ficam de fora). */
export function ViewBeacon({ slug, page }: { slug: string; page: string }) {
  useEffect(() => {
    const body = new FormData();
    body.set("slug", slug);
    body.set("page", page);
    void fetch("/api/public/page-view", { method: "POST", body, keepalive: true }).catch(() => {});
  }, [slug, page]);
  return null;
}
