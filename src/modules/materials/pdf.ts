/**
 * PDF mínimo (A4, Helvetica, WinAnsi), sem dependência. Puro: o mesmo conteúdo gera os mesmos bytes.
 * Sem marcação estrutural (tags); a alternativa acessível é a versão em HTML.
 */
import type { MaterialContent } from "./templates";

const W = 595, H = 842, MARGIN = 56;
const SPECIAL: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99,
};
/** Texto em bytes WinAnsi (como string latin1); o que não existe na fonte vira "?". */
const ansi = (text: string) => Array.from(text.normalize("NFC").replace(/\s/gu, " "), (ch) => {
  const code = ch.codePointAt(0)!;
  if (SPECIAL[ch]) return String.fromCharCode(SPECIAL[ch]);
  return (code >= 32 && code < 127) || (code >= 160 && code <= 255) ? ch : "?";
}).join("");
const escape = (s: string) => s.replace(/[\\()]/g, "\\$&");

/** Largura aproximada em unidades de 1 em, folgada para não estourar a margem. */
const width = (s: string) => Array.from(s).reduce((t, c) => t + (
  "ijl.,:;'|!".includes(c) ? 0.29 : " fIrt()[]-/".includes(c) ? 0.39 : "mMW%@".includes(c) ? 0.92 : c !== c.toLowerCase() ? 0.73 : 0.58), 0);

export function wrap(text: string, size: number, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/u).filter(Boolean)) {
    // Palavra maior que a linha (endereço longo) é cortada.
    while (width(word) * size > max) {
      let n = word.length;
      while (n > 1 && width(word.slice(0, n)) * size > max) n--;
      if (line) lines.push(line);
      lines.push(word.slice(0, n));
      line = "";
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (width(next) * size > max) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export function renderPdf(doc: Partial<MaterialContent> & Pick<MaterialContent, "title" | "intro" | "sections" | "notes">): Uint8Array {
  const pages: string[] = [];
  let ops = "", y = H - MARGIN;
  const flush = () => { if (ops) pages.push(ops); ops = ""; y = H - MARGIN; };
  const write = (text: string, size: number, bold = false, indent = 0, gap = 4, bullet = false) => {
    wrap(text, size, W - 2 * MARGIN - indent).forEach((line, i) => {
      if (y - size < MARGIN) flush();
      y -= size;
      const font = bold ? "F2" : "F1";
      if (bullet && i === 0) ops += `BT /${font} ${size} Tf ${MARGIN} ${y} Td (${ansi("•")}) Tj ET\n`;
      ops += `BT /${font} ${size} Tf ${MARGIN + indent} ${y} Td (${escape(ansi(line))}) Tj ET\n`;
      y -= size * 0.35;
    });
    y -= gap;
  };
  write(doc.title, 22, true, 0, 10);
  write(doc.intro, 11, false, 0, 10);
  for (const section of doc.sections) {
    if (y < MARGIN + 60) flush(); // título não fica sozinho no fim da página
    write(section.heading, 14, true, 0, 6);
    if (section.text) write(section.text, 11, false, 0, 6);
    for (const item of section.items) write(item, 11, false, 14, 3, true);
    y -= 8;
  }
  for (const note of doc.notes) write(note, 9, false, 0, 3);
  flush();

  // 1 catálogo, 2 árvore de páginas, 3 e 4 fontes, 5 informações; depois página + conteúdo.
  const kids = pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ");
  const title = Array.from(doc.title, (c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Lang (pt-BR) /ViewerPreferences << /DisplayDocTitle true >> >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    font("Helvetica"), font("Helvetica-Bold"),
    `<< /Title <FEFF${title}> >>`,
    ...pages.flatMap((content, i) => {
      const body = `${content}BT /F1 8 Tf ${W - MARGIN - 40} 30 Td (${i + 1}/${pages.length}) Tj ET\n`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`,
        `<< /Length ${body.length} >>\nstream\n${body}endstream`,
      ];
    }),
  ];
  // Cada caractere é um byte (latin1), então o comprimento da string é o deslocamento.
  let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export function renderHtml(doc: MaterialContent) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${html(doc.title)}</title>`
    + `<style>body{font:1rem/1.5 system-ui,sans-serif;max-width:42rem;margin:auto;padding:1rem}</style></head><body><main><h1>${html(doc.title)}</h1><p>${html(doc.intro)}</p>`
    + doc.sections.map((s) => `<h2>${html(s.heading)}</h2>${s.text ? `<p>${html(s.text)}</p>` : ""}`
      + (s.items.length ? `<ul>${s.items.map((i) => `<li>${html(i)}</li>`).join("")}</ul>` : "")).join("")
    + doc.notes.map((n) => `<p><small>${html(n)}</small></p>`).join("") + "</main></body></html>";
}
