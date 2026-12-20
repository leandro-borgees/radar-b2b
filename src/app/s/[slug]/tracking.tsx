"use client";
import { useEffect } from "react";
import { TRACKING_KEYS } from "@/modules/site/origin";

const STORE = "radar-origem";
export function readTracking(): Record<string, string> {
  const params = new URLSearchParams(window.location.search);
  const current = Object.fromEntries(TRACKING_KEYS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])));
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "{}");
    const next = Object.keys(current).length ? current : saved;
    sessionStorage.setItem(STORE, JSON.stringify(next));
    return next;
  } catch {
    return current;
  }
}
/** Guarda UTMs e cliques de anúncio da entrada para o envio do formulário. */
export function Tracking() {
  useEffect(() => { readTracking(); }, []);
  return null;
}
