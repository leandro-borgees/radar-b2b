import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = { title: "Radar B2B", description: "Plataforma comercial para brindes e gráficas" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="pt-BR" className={inter.variable}><body className="bg-bg text-ink antialiased">{children}</body></html>;
}
