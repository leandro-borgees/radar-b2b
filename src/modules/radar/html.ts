/** Leitor mínimo de HTML e seletores (tag, .classe, #id, [attr], [attr=v], descendente). Não executa nada. */
import { decodeEntities } from "./text";

export type Node = { tag: string; attrs: Record<string, string>; children: (Node | string)[]; parent: Node | null };
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

export function parseHtml(html: string): Node {
  const root: Node = { tag: "#root", attrs: {}, children: [], parent: null };
  let current = root, depth = 0;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<(script|style|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    // Link sem a aspa final (<a href="x>x</a>) engoliria os itens seguintes: fecha a aspa.
    .replace(/(\shref="[^"<>]*)>(?=[^"<>]*<\/a>)/gi, '$1">');
  for (const [token] of clean.matchAll(/<\/?[A-Za-z][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>|<|[^<]+/g)) {
    if (token.length === 1 || token[0] !== "<") {
      const text = decodeEntities(token);
      current.children.push(text);
    } else if (token[1] === "/") {
      const tag = token.slice(2, -1).trim().toLowerCase();
      for (let n: Node | null = current, up = 1; n && n !== root; n = n.parent, up++) {
        if (n.tag === tag) { current = n.parent!; depth -= up; break; }
      }
    } else {
      const tag = /^<([\w:-]+)/.exec(token)![1].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const m of token.slice(tag.length + 1, -1).matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g))
        attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
      const node: Node = { tag, attrs, children: [], parent: current };
      current.children.push(node);
      // Limite de profundidade evita estouro de pilha em HTML hostil.
      if (!VOID.has(tag) && !token.endsWith("/>") && depth < 200) { current = node; depth++; }
    }
  }
  return root;
}

export const textOf = (n: Node): string =>
  n.children.map((c) => (typeof c === "string" ? c : textOf(c))).join(" ").replace(/\s+/g, " ").trim();

function compile(selector: string) {
  return selector.trim().split(/\s+/).map((part) => {
    if (!/^(?:[\w-]+)?(?:[.#][\w-]+|\[[\w:-]+(?:=(?:"[^"\]]*"|'[^'\]]*'|[\w-]+))?\])*$/.test(part))
      throw new Error(`Seletor não suportado: ${part}`);
    const tag = /^[\w-]+/.exec(part)?.[0].toLowerCase();
    const tests: ((n: Node) => boolean)[] = tag ? [(n) => n.tag === tag] : [];
    for (const [, kind, name] of part.replace(/\[[^\]]*\]/g, "").matchAll(/([.#])([\w-]+)/g))
      tests.push(kind === "#" ? (n) => n.attrs.id === name : (n) => (n.attrs.class ?? "").split(/\s+/).includes(name));
    for (const [, attr, value] of part.matchAll(/\[([\w:-]+)(?:=["']?([^"'\]]*)["']?)?\]/g))
      tests.push(value === undefined ? (n) => attr in n.attrs : (n) => n.attrs[attr] === value);
    return (n: Node) => tests.every((t) => t(n));
  });
}

export function select(root: Node, selector: string): Node[] {
  const parts = compile(selector);
  const found: Node[] = [];
  const walk = (n: Node) => {
    for (const c of n.children) {
      if (typeof c === "string") continue;
      if (parts[parts.length - 1](c)) {
        let i = parts.length - 2;
        for (let p = c.parent; p && p !== root && i >= 0; p = p.parent) if (parts[i](p)) i--;
        if (i < 0) found.push(c);
      }
      walk(c);
    }
  };
  walk(root);
  return found;
}
