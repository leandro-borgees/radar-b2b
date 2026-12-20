export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente ausente: ${name}`);
  return v;
}
export const flag = (name: string) => process.env[name] === "true";
export const supabaseUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL ?? env("NEXT_PUBLIC_SUPABASE_URL");
export const publishableKey = () => process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
export const appUrl = () => process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
