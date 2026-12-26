/** Diferença entre duas versões de um texto, por palavra ou por linha (maior subsequência comum). */
export type Part = { op: "same" | "add" | "del"; text: string };

export function diffText(before: string, after: string, by: "word" | "line"): Part[] {
  // Cada pedaço leva o separador junto; assim a junção reconstrói o texto.
  const split = (s: string) => s.match(by === "line" ? /[^\n]*\n|[^\n]+/g : /\s*\S+\s*/g) ?? [];
  const a = split(before), b = split(after);
  // O separador final não conta na comparação ("c " = "c").
  const eq = (i: number, j: number) => a[i].trim() === b[j].trim();
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = eq(i, j) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const out: Part[] = [];
  const push = (op: Part["op"], text: string) => {
    const last = out[out.length - 1];
    if (last?.op === op) last.text += text;
    else out.push({ op, text });
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && eq(i, j)) { push("same", b[j]); i++; j++; }
    else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) push("del", a[i++]);
    else push("add", b[j++]);
  }
  return out;
}
