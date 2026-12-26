/**
 * PDF mínimo (A4, Helvetica, WinAnsi), sem dependência. Puro: o mesmo conteúdo gera os mesmos bytes.
 * Com marcação estrutural básica; a versão em HTML segue como alternativa.
 */
import type { PdfImage } from "@/modules/sales/pdf-image";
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

type Kid = { page: number; mcid: number; link?: number };
type Block = { tag: "H1" | "H2" | "P" | "LI"; kids: Kid[] };
type Link = { page: number; rect: number[]; url: string; block: number };
/** Primeiro endereço https do texto, sem a pontuação do fim. */
const URL_RE = /https:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]]/g;

/**
 * Marcação básica de acessibilidade (título, idioma, títulos, parágrafos e listas na ordem de leitura),
 * sem pretender conformidade PDF/UA. `links` torna clicáveis os endereços https do texto.
 */
export function renderPdf(doc: Partial<MaterialContent> & Pick<MaterialContent, "title" | "intro" | "sections" | "notes">,
  options: { links?: boolean; logo?: PdfImage | null; images?: (PdfImage | null | undefined)[][] } = {}): Uint8Array {
  // Imagens (decorativas) usadas, na ordem em que viram objetos do arquivo.
  const used: PdfImage[] = [];
  const pages: string[] = [], blocks: Block[] = [], links: Link[] = [];
  let ops = "", y = H - MARGIN, mcid = 0;
  const flush = () => { if (ops) pages.push(ops); ops = ""; y = H - MARGIN; mcid = 0; };
  const write = (text: string, size: number, tag: Block["tag"], bold = false, indent = 0, gap = 4) => {
    const block: Block = { tag, kids: [] };
    blocks.push(block);
    const whole = text.split(/\s+/u).filter(Boolean).join(" ");
    // Endereço inválido fica como texto. `href` preserva o que já veio codificado.
    const urls = options.links ? [...whole.matchAll(URL_RE)].filter((m) => URL.canParse(m[0])) : [];
    let at = 0;
    wrap(text, size, W - 2 * MARGIN - indent).forEach((line, i) => {
      if (y - size < MARGIN) flush();
      y -= size;
      const font = bold ? "F2" : "F1";
      let show = `BT /${font} ${size} Tf ${MARGIN + indent} ${y} Td (${escape(ansi(line))}) Tj ET\n`;
      if (tag === "LI" && i === 0) show = `BT /${font} ${size} Tf ${MARGIN} ${y} Td (${ansi("•")}) Tj ET\n${show}`;
      // Endereço quebrado em várias linhas ganha um retângulo por linha, todos para o endereço inteiro.
      const from = whole.indexOf(line, at), to = from + line.length;
      at = to;
      const url = urls.find((m) => m.index < to && m.index + m[0].length > from);
      const kid: Kid = { page: pages.length, mcid: mcid++ };
      if (url) {
        kid.link = links.length;
        const right = Math.min(W - MARGIN, MARGIN + indent + width(line) * size);
        links.push({ page: pages.length, rect: [MARGIN + indent, y - size * 0.25, right, y + size], url: url[0], block: blocks.length - 1 });
      }
      block.kids.push(kid);
      ops += `/${url ? "Link" : tag === "LI" ? "LBody" : tag} <</MCID ${kid.mcid}>> BDC\n${show}EMC\n`;
      y -= size * 0.35;
    });
    y -= gap;
  };
  const draw = (image: PdfImage, x: number, maxW: number, maxH: number) => {
    const turned = (image.turn ?? 1) >= 5;
    const iw = turned ? image.height : image.width, ih = turned ? image.width : image.height;
    const scale = Math.min(maxW / iw, maxH / ih), w = iw * scale, h = ih * scale;
    if (y - h - 24 < MARGIN) flush();
    y -= h;
    if (!used.includes(image)) used.push(image);
    // Fotos de celular guardam a rotação no EXIF: a matriz desfaz (1, 3, 6 e 8).
    const m = image.turn === 3 ? [-w, 0, 0, -h, x + w, y + h] : image.turn === 6 ? [0, -h, w, 0, x, y + h]
      : image.turn === 8 ? [0, h, -w, 0, x + w, y] : [w, 0, 0, h, x, y];
    ops += `/Artifact BMC q ${m.map((v) => v.toFixed(2)).join(" ")} cm /Im${used.indexOf(image)} Do Q EMC\n`;
    y -= 4;
  };
  if (options.logo) draw(options.logo, MARGIN, 180, 48);
  write(doc.title, 22, "H1", true, 0, 10);
  write(doc.intro, 11, "P", false, 0, 10);
  for (const [at, section] of doc.sections.entries()) {
    if (y < MARGIN + 60) flush(); // título não fica sozinho no fim da página
    write(section.heading, 14, "H2", true, 0, 6);
    if (section.text) write(section.text, 11, "P", false, 0, 6);
    section.items.forEach((item, n) => {
      const image = options.images?.[at]?.[n];
      if (image) draw(image, MARGIN + 14, 64, 64);
      write(item, 11, "LI", false, 14, 3);
    });
    y -= 8;
  }
  for (const note of doc.notes) write(note, 9, "P", false, 0, 3);
  flush();

  // 1 catálogo, 2 árvore de páginas, 3 e 4 fontes, 5 informações; depois página + conteúdo, links e estrutura.
  const pageId = (i: number) => 6 + i * 2;
  const linkId = (i: number) => 6 + pages.length * 2 + i;
  const rootId = linkId(links.length), documentId = rootId + 1, parentTreeId = rootId + 2;
  const kids = pages.map((_, i) => `${pageId(i)} 0 R`).join(" ");
  const title = Array.from(doc.title, (c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;

  const elements: string[] = [];
  const owners: number[][] = pages.map(() => []), linkOwners: number[] = [];
  const add = (tag: string, parent: number, children: (id: number) => string[]) => {
    const id = parentTreeId + 1 + elements.length;
    const at = elements.push("") - 1;
    elements[at] = `<< /Type /StructElem /S /${tag} /P ${parent} 0 R /K [${children(id).join(" ")}] >>`;
    return id;
  };
  const content = (block: Block, owner: number) => block.kids.map((k) => {
    const mcr = `<< /Type /MCR /Pg ${pageId(k.page)} 0 R /MCID ${k.mcid} >>`;
    if (k.link === undefined) { owners[k.page][k.mcid] = owner; return mcr; }
    const id = add("Link", owner, () => [mcr, `<< /Type /OBJR /Pg ${pageId(k.page)} 0 R /Obj ${linkId(k.link!)} 0 R >>`]);
    owners[k.page][k.mcid] = id;
    linkOwners[k.link] = id;
    return `${id} 0 R`;
  });
  const top: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].tag !== "LI") { top.push(add(blocks[i].tag, documentId, (id) => content(blocks[i], id))); continue; }
    top.push(add("L", documentId, (list) => {
      const items: string[] = [];
      for (; blocks[i]?.tag === "LI"; i++) {
        items.push(`${add("LI", list, (li) => [`${add("LBody", li, (body) => content(blocks[i], body))} 0 R`])} 0 R`);
      }
      i--;
      return items;
    }));
  }
  const nums = [
    ...owners.map((ids, i) => `${i} [${ids.map((id) => `${id} 0 R`).join(" ")}]`),
    ...linkOwners.map((id, i) => `${pages.length + i} ${id} 0 R`),
  ].join(" ");

  // Objetos de imagem vêm depois da estrutura; a máscara de transparência logo após a sua imagem.
  const imageIds: number[] = [];
  let nextId = parentTreeId + 1 + elements.length;
  for (const image of used) { imageIds.push(nextId); nextId += image.mask ? 2 : 1; }
  const xobjects = used.length ? ` /XObject << ${imageIds.map((id, i) => `/Im${i} ${id} 0 R`).join(" ")} >>` : "";
  const stream = (dict: string, data: Buffer) => `<< /Type /XObject /Subtype /Image ${dict} /Length ${data.length} >>\nstream\n${data.toString("latin1")}\nendstream`;

  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /Lang (pt-BR) /ViewerPreferences << /DisplayDocTitle true >> /MarkInfo << /Marked true >> /StructTreeRoot ${rootId} 0 R >>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    font("Helvetica"), font("Helvetica-Bold"),
    `<< /Title <FEFF${title}> >>`,
    ...pages.flatMap((body, i) => {
      const stream = `${body}/Artifact BMC\nBT /F1 8 Tf ${W - MARGIN - 40} 30 Td (${i + 1}/${pages.length}) Tj ET\nEMC\n`;
      const annots = links.flatMap((l, n) => (l.page === i ? [`${linkId(n)} 0 R`] : []));
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects} >> /Contents ${pageId(i) + 1} 0 R /StructParents ${i}${annots.length ? ` /Tabs /S /Annots [${annots.join(" ")}]` : ""} >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
      ];
    }),
    ...links.map((l, n) => {
      const uri = escape(new URL(l.url).href);
      return `<< /Type /Annot /Subtype /Link /Rect [${l.rect.map((v) => v.toFixed(2)).join(" ")}] /Border [0 0 0] /F 4 /StructParent ${pages.length + n} /Contents (${uri}) /A << /S /URI /URI (${uri}) >> >>`;
    }),
    `<< /Type /StructTreeRoot /K ${documentId} 0 R /ParentTree ${parentTreeId} 0 R /ParentTreeNextKey ${pages.length + links.length} >>`,
    `<< /Type /StructElem /S /Document /P ${rootId} 0 R /K [${top.map((id) => `${id} 0 R`).join(" ")}] >>`,
    `<< /Nums [${nums}] >>`,
    ...elements,
    ...used.flatMap((image, i) => {
      const size = `/Width ${image.width} /Height ${image.height}`;
      return [
        stream(`${size} ${image.dict}${image.mask ? ` /SMask ${imageIds[i] + 1} 0 R` : ""}`, image.data),
        ...(image.mask ? [stream(`${size} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, image.mask)] : []),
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
/** Texto escapado, com os endereços https clicáveis. */
const linked = (s: string) => {
  let out = "", at = 0;
  for (const m of s.matchAll(URL_RE)) {
    out += `${html(s.slice(at, m.index))}<a href="${html(m[0])}" rel="noopener noreferrer">${html(m[0])}</a>`;
    at = m.index + m[0].length;
  }
  return out + html(s.slice(at));
};
export function renderHtml(doc: MaterialContent) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${html(doc.title)}</title>`
    + `<style>body{font:1rem/1.5 system-ui,sans-serif;max-width:42rem;margin:auto;padding:1rem}</style></head><body><main><h1>${html(doc.title)}</h1><p>${linked(doc.intro)}</p>`
    + doc.sections.map((s) => `<h2>${html(s.heading)}</h2>${s.text ? `<p>${linked(s.text)}</p>` : ""}`
      + (s.items.length ? `<ul>${s.items.map((i) => `<li>${linked(i)}</li>`).join("")}</ul>` : "")).join("")
    + doc.notes.map((n) => `<p><small>${linked(n)}</small></p>`).join("") + "</main></body></html>";
}
