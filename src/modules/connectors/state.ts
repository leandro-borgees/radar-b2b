export type ConnectorState = { state: string; verifier: string; workspaceId: string; connectionId: string };

/** O state da URL precisa bater com o cookie httpOnly e com o workspace atual. */
export function readConnectorState(cookie: string | undefined, state: string | null, workspaceId: string): ConnectorState | null {
  if (!cookie || !state) return null;
  try {
    const s = JSON.parse(cookie) as ConnectorState;
    return s.state === state && s.workspaceId === workspaceId && s.verifier && s.connectionId ? s : null;
  } catch {
    return null;
  }
}
