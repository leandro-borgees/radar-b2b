import { redirect } from "next/navigation";

const withParam = (path: string, key: string, value: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;

/** Encerram uma server action com retorno claro. Não chame dentro de try/catch. */
export const done = (path: string, msg: string): never => redirect(withParam(path, "ok", msg));
export const fail = (path: string, msg: string): never => redirect(withParam(path, "erro", msg));
