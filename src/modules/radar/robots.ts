/** robots.txt: grupo do nosso agente (ou "*"), regra mais longa vence; empate libera. */
export function parseRobots(text: string, agent = "radarb2b") {
  type Group = { agents: string[]; rules: { allow: boolean; path: string }[]; delay?: number };
  const groups: Group[] = [];
  let current: Group | null = null;
  let readingAgents = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*([^#]*)/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === "user-agent") {
      if (!readingAgents) { current = { agents: [], rules: [] }; groups.push(current); }
      current!.agents.push(value.toLowerCase());
      readingAgents = true;
      continue;
    }
    readingAgents = false;
    if (!current) continue;
    if ((key === "allow" || key === "disallow") && value) current.rules.push({ allow: key === "allow", path: value });
    if (key === "crawl-delay" && Number(value) > 0) current.delay = Number(value);
  }
  const own = groups.filter((g) => g.agents.some((a) => a !== "*" && a && agent.includes(a)));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  return {
    delay: chosen.find((g) => g.delay)?.delay,
    allows(path: string) {
      let best = { length: -1, allow: true };
      for (const r of rules) {
        if (!matches(r.path, path)) continue;
        if (r.path.length > best.length || (r.path.length === best.length && r.allow)) best = { length: r.path.length, allow: r.allow };
      }
      return best.allow;
    },
  };
}

// Casamento linear de "*" e "$", sem montar regex a partir de conteúdo externo.
function matches(pattern: string, path: string) {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (anchored && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchored || at === path.length;
}
