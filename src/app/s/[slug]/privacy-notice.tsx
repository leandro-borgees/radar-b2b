/** Aviso curto e factual das páginas públicas; a política é a que a própria empresa configurou. */
export function PrivacyNotice({ url, className, children }: { url?: string; className?: string; children: React.ReactNode }) {
  return (
    <p className={className}>
      {children} Se você chegou por um anúncio, o código do clique é guardado para medir o resultado e pode ser informado à plataforma do anúncio.
      {url && <>{" "}<a className="underline" href={url} target="_blank" rel="noopener noreferrer">Política de privacidade</a></>}
    </p>
  );
}
