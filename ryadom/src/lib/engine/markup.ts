import {
  align,
  decodeBuffer,
  ensureUtf8Declaration,
  needsTranslation,
  rewriteLooseText,
  type StringTranslator,
} from "@/lib/engine/text-utils";

const FB2_SKIP = new Set([
  "first-name",
  "last-name",
  "middle-name",
  "nickname",
  "email",
  "home-page",
  "genre",
  "lang",
  "src-lang",
  "isbn",
  "id",
  "program-used",
  "date",
  "version",
]);

function skipNode(node: Text, mode: "html" | "xml" | "fb2"): boolean {
  let parent = node.parentElement;
  while (parent) {
    const name = (parent.localName || parent.nodeName).toLowerCase();
    if (name === "script" || name === "style" || name === "code" || name === "pre" || name === "binary") return true;
    if (name.endsWith("binary-data")) return true;
    if (mode === "fb2" && FB2_SKIP.has(name)) return true;
    parent = parent.parentElement;
  }
  return false;
}

export async function translateMarkup(source: string, translate: StringTranslator, mode: "html" | "xml" | "fb2"): Promise<string> {
  const doc = new DOMParser().parseFromString(source, mode === "html" ? "text/html" : "application/xml");
  if (mode !== "html" && doc.querySelector("parsererror")) return rewriteLooseText(source, translate);
  const nodes: Text[] = [];
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current instanceof Text && needsTranslation(current.data) && !skipNode(current, mode)) nodes.push(current);
    current = walker.nextNode();
  }
  if (nodes.length === 0) return source;
  const translated = await translate(nodes.map((node) => node.data));
  nodes.forEach((node, index) => {
    node.data = align(node.data, translated[index] ?? node.data);
  });
  if (mode === "html") {
    const doctype = source.match(/^\s*<!DOCTYPE[^>]*>/i)?.[0];
    return `${doctype ? `${doctype}\n` : ""}${doc.documentElement?.outerHTML ?? source}`;
  }
  const serialized = new XMLSerializer().serializeToString(doc).replace(/^\s*<\?xml[^?]*\?>\s*/i, "");
  const prolog = source.match(/^\s*<\?xml[^?]*\?>\s*/i)?.[0] ?? "";
  return ensureUtf8Declaration(prolog + serialized);
}

export function decodeMaybeXml(data: Uint8Array): string {
  return decodeBuffer(data);
}

function maskMarkdown(source: string): { text: string; masks: string[] } {
  const masks: string[] = [];
  const put = (block: string) => {
    const token = `⟦M${masks.length}⟧`;
    masks.push(block);
    return token;
  };
  const text = source.replace(/```[\s\S]*?```/g, put).replace(/`[^`\n]+`/g, put);
  return { text, masks };
}

export async function translatePlain(source: string, translate: StringTranslator, mode: "text" | "md"): Promise<string> {
  if (mode === "text") {
    const [translated] = await translate([source]);
    return translated ?? source;
  }
  const masked = maskMarkdown(source);
  const [translated] = await translate([masked.text]);
  let out = translated ?? masked.text;
  masked.masks.forEach((block, index) => {
    out = out.split(`⟦M${index}⟧`).join(block);
  });
  return out;
}

export async function translateCsv(source: string, translate: StringTranslator, delimiter: string): Promise<string> {
  const rows = parseCsv(source, delimiter);
  const refs: { row: number; cell: number }[] = [];
  const items: string[] = [];
  rows.forEach((row, rowIndex) => {
    row.forEach((cell, cellIndex) => {
      if (!needsTranslation(cell)) return;
      refs.push({ row: rowIndex, cell: cellIndex });
      items.push(cell);
    });
  });
  const translated = items.length ? await translate(items) : [];
  refs.forEach((ref, index) => {
    rows[ref.row][ref.cell] = translated[index] ?? rows[ref.row][ref.cell];
  });
  return rows
    .map((row) => row.map((cell) => (delimiter === "\t" ? cell.replaceAll("\t", " ") : quoteCsv(cell, delimiter))).join(delimiter))
    .join("\n");
}

function quoteCsv(value: string, delimiter: string): string {
  if (/["\n\r]/.test(value) || value.includes(delimiter)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function detectDelimiter(text: string, ext: string): string {
  if (ext === "tsv") return "\t";
  const sample = text.slice(0, 4000);
  const commas = sample.split(",").length;
  const semis = sample.split(";").length;
  return semis > commas ? ";" : ",";
}

export async function translateJson(source: string, translate: StringTranslator): Promise<string> {
  const value = JSON.parse(source) as unknown;
  const refs: { parent: Record<string, unknown> | unknown[]; key: string | number; text: string }[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        if (typeof item === "string") {
          if (needsTranslation(item) && !/^https?:\/\//i.test(item) && !/^[\w.+-]+@[\w.-]+$/.test(item)) {
            refs.push({ parent: node, key: index, text: item });
          }
        } else visit(item);
      });
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [key, item] of Object.entries(node)) {
      if (typeof item === "string") {
        if (needsTranslation(item) && !/^https?:\/\//i.test(item) && !/^[\w.+-]+@[\w.-]+$/.test(item)) {
          refs.push({ parent: node as Record<string, unknown>, key, text: item });
        }
      } else visit(item);
    }
  };
  visit(value);
  const translated = refs.length ? await translate(refs.map((ref) => ref.text)) : [];
  refs.forEach((ref, index) => {
    if (Array.isArray(ref.parent)) ref.parent[ref.key as number] = translated[index] ?? ref.text;
    else ref.parent[ref.key as string] = translated[index] ?? ref.text;
  });
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function translateCaptions(source: string, translate: StringTranslator, vtt: boolean): Promise<string> {
  const blocks = source.split(/\n{2,}/);
  const refs: { block: number; line: number }[] = [];
  const items: string[] = [];
  const lines = blocks.map((block) => block.split("\n"));
  lines.forEach((block, blockIndex) => {
    block.forEach((line, lineIndex) => {
      if (vtt && blockIndex === 0 && /WEBVTT/i.test(line)) return;
      if (/^\d+$/.test(line.trim())) return;
      if (/-->/.test(line)) return;
      if (!needsTranslation(line)) return;
      refs.push({ block: blockIndex, line: lineIndex });
      items.push(line);
    });
  });
  const translated = items.length ? await translate(items) : [];
  refs.forEach((ref, index) => {
    lines[ref.block][ref.line] = align(lines[ref.block][ref.line], translated[index] ?? lines[ref.block][ref.line]);
  });
  return lines.map((block) => block.join("\n")).join("\n\n");
}

export function extractLegacyText(data: Uint8Array): string {
  const pieces: string[] = [];
  let buffer = "";
  const flush = () => {
    const text = buffer.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").replace(/[ \t]+\n/g, "\n").trim();
    buffer = "";
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    if (text.length >= 24 && letters / text.length > 0.45 && /\s/.test(text)) pieces.push(text);
  };
  for (let index = 0; index + 1 < data.length; index += 2) {
    const code = data[index] | (data[index + 1] << 8);
    if (code === 10 || code === 13) {
      buffer += "\n";
      continue;
    }
    if (code >= 32 && code < 0xfff0 && code !== 0x7f) {
      buffer += String.fromCharCode(code);
      if (buffer.length > 4000) flush();
    } else flush();
  }
  flush();
  const unique: string[] = [];
  for (const piece of pieces) {
    const index = unique.findIndex((item) => item.includes(piece) || piece.includes(item));
    if (index >= 0) {
      if (piece.length > unique[index].length) unique[index] = piece;
    } else unique.push(piece);
  }
  return unique.join("\n\n");
}
