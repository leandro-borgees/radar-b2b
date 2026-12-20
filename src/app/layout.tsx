import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "Radar B2B", description: "Plataforma comercial para brindes e gráficas" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="pt-BR"><body className="bg-stone-50 text-stone-900 antialiased">{children}</body></html>;
}
