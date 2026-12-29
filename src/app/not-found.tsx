import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg p-8 text-center">
      <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-control bg-green text-lg font-extrabold text-white">R</span>
      <div>
        <h1 className="text-2xl font-bold text-ink">Página não encontrada</h1>
        <p className="mt-1 text-muted">Esse endereço não existe no Radar B2B, ou você não tem acesso a ele.</p>
      </div>
      <Link href="/inicio" className="inline-flex items-center justify-center rounded-full bg-green px-4 py-2 text-sm font-semibold text-white hover:bg-green-deep">
        Voltar para a visão geral
      </Link>
    </div>
  );
}
