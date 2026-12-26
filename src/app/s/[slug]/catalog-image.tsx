import Image from "next/image";
import { supabaseUrl } from "@/lib/env";
import { catalogUrl } from "@/modules/site/data";

/**
 * Foto do catálogo (bucket público) redimensionada e em formato leve pelo otimizador do Next.
 * Em endereço local o otimizador recusa o IP: a foto vai como está.
 */
export function CatalogImage(props: { path: string; alt: string; sizes: string; width: number; height: number; className?: string; first?: boolean }) {
  const { path, first, alt, ...rest } = props;
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/.test(supabaseUrl());
  return <Image {...rest} alt={alt} src={catalogUrl(path)} unoptimized={local} loading={first ? "eager" : "lazy"} fetchPriority={first ? "high" : "auto"} />;
}
