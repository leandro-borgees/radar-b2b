import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestReset, setPassword } from "@/app/senha/actions";
import { GET } from "@/app/senha/confirmar/route";
import { passwordSchema, RECOVERY_COOKIE, RECOVERY_SECONDS, sealRecovery, validRecovery } from "@/app/senha/recovery";

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  rpc: vi.fn(),
  auth: {
    resetPasswordForEmail: vi.fn(), exchangeCodeForSession: vi.fn(), getUser: vi.fn(),
    updateUser: vi.fn(), signOut: vi.fn(),
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
  cookies: async () => ({
    get: (n: string) => (h.jar.has(n) ? { value: h.jar.get(n) } : undefined),
    set: (n: string, v: string) => h.jar.set(n, v),
    delete: ({ name }: { name: string }) => h.jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); } }));
vi.mock("@/lib/supabase/server", () => ({ userClient: async () => ({ auth: h.auth }) }));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => ({ rpc: h.rpc }) }));

const form = (data: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
};
const target = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x: Error) => x);
  return decodeURIComponent(e?.message.replace("REDIRECT ", "") ?? "");
};
const request = async (email: string) => {
  const p = target(requestReset(form({ email })));
  await vi.runAllTimersAsync();
  return p;
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.exemplo.test/");
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.jar.clear();
  h.rpc.mockResolvedValue({ data: true });
  h.auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  h.auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  h.auth.updateUser.mockResolvedValue({ error: null });
});

describe("pedido de recuperação", () => {
  it("responde igual em sucesso, erro e exceção", async () => {
    const ok = await request("a@exemplo.test");
    h.auth.resetPasswordForEmail.mockResolvedValueOnce({ error: { code: "over_email_send_rate_limit" } });
    const failed = await request("b@exemplo.test");
    h.auth.resetPasswordForEmail.mockRejectedValueOnce(new Error("rede"));
    const thrown = await request("c@exemplo.test");
    expect(ok).toContain("/senha?ok=");
    expect([failed, thrown]).toEqual([ok, ok]);
  });
  it("normaliza o e-mail e usa o endereço do app no retorno", async () => {
    await request("  A@Exemplo.test ");
    expect(h.auth.resetPasswordForEmail).toHaveBeenCalledWith("a@exemplo.test",
      { redirectTo: "https://app.exemplo.test/senha/confirmar" });
  });
  it("não envia acima do limite ou se o limitador falhar", async () => {
    h.rpc.mockResolvedValue({ data: null });
    expect(await request("a@exemplo.test")).toContain("Muitas tentativas");
    expect(h.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});

describe("retorno do e-mail", () => {
  const open = (query: string) => target(GET(new Request(`https://app.exemplo.test/senha/confirmar${query}`)));

  it("marca a sessão só no fluxo de recuperação e ignora destinos na URL", async () => {
    h.auth.exchangeCodeForSession.mockResolvedValue({ data: { user: { id: "u1" }, redirectType: "recovery" }, error: null });
    expect(await open("?code=x&next=https://mal.test")).toBe("/senha/nova");
    expect(validRecovery(h.jar.get(RECOVERY_COOKIE), "u1")).toBe(true);
  });
  it("recusa outro tipo de código e encerra a sessão criada", async () => {
    h.auth.exchangeCodeForSession.mockResolvedValue({ data: { user: { id: "u1" }, redirectType: null }, error: null });
    expect(await open("?code=x")).toContain("/senha?erro=");
    expect(h.jar.size).toBe(0);
    expect(h.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
  it("recusa link sem código", async () => {
    expect(await open("?error=access_denied")).toContain("/senha?erro=");
    expect(h.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });
});

describe("nova senha", () => {
  const save = (password = "senha-nova-1", confirm = password) => target(setPassword(form({ password, confirm })));

  it("valida tamanho e confirmação", () => {
    for (const [password, confirm] of [["curta", "curta"], ["x".repeat(73), "x".repeat(73)], ["12345678", "12345679"]]) {
      expect(passwordSchema.safeParse({ password, confirm }).success).toBe(false);
    }
  });
  it("exige marca válida, do mesmo usuário e dentro do prazo", async () => {
    const expired = sealRecovery("u1", Date.now() - RECOVERY_SECONDS * 1000 - 1);
    for (const marker of [undefined, "forjada", expired, sealRecovery("u2")]) {
      h.jar.clear();
      if (marker) h.jar.set(RECOVERY_COOKIE, marker);
      expect(await save()).toContain("/senha?erro=");
    }
    expect(h.auth.updateUser).not.toHaveBeenCalled();
  });
  it("troca a senha, apaga a marca e encerra as sessões", async () => {
    h.jar.set(RECOVERY_COOKIE, sealRecovery("u1"));
    expect(await save()).toContain("/login?ok=");
    expect(h.auth.updateUser).toHaveBeenCalledWith({ password: "senha-nova-1" });
    expect(h.jar.size).toBe(0);
    expect(h.auth.signOut).toHaveBeenCalled();
  });
  it("mantém a marca quando o Supabase recusa", async () => {
    h.jar.set(RECOVERY_COOKIE, sealRecovery("u1"));
    h.auth.updateUser.mockResolvedValue({ error: { code: "same_password" } });
    expect(await save()).toContain("diferente da atual");
    expect(h.jar.size).toBe(1);
  });
});
