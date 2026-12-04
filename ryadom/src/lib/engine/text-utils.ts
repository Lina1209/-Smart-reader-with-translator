export const MAX_PAGES = 500;
export const MAX_SOURCE_CHARS = 2_000_000;
export const MAX_FILE_BYTES = 120 * 1024 * 1024;

export type StringTranslator = (items: string[]) => Promise<string[]>;

export function needsTranslation(value: string): boolean {
  return /\p{L}/u.test(value);
}

export function looksBinary(value: string): boolean {
  const text = value.trim();
  if (text.length < 80) return false;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(text)) return false;
  const spaces = text.match(/\s/g)?.length ?? 0;
  return spaces < text.length * 0.05;
}

export function align(source: string, translated: string): string {
  if (!translated) return source;
  const lead = source.match(/^\s*/)?.[0] ?? "";
  const trail = source.match(/\s*$/)?.[0] ?? "";
  if (lead && translated.startsWith(lead) && (!trail || translated.endsWith(trail))) {
    return translated;
  }
  const core = translated.trim();
  if (!core) return source;
  return `${lead}${core}${trail}`;
}

const ENT_LT = "&" + "lt;";
const ENT_GT = "&" + "gt;";
const ENT_QUOT = "&" + "quot;";
const ENT_APOS = "&" + "apos;";
const ENT_AMP = "&" + "amp;";

export function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replaceAll(ENT_LT, "<")
    .replaceAll(ENT_GT, ">")
    .replaceAll(ENT_QUOT, '"')
    .replaceAll(ENT_APOS, "'")
    .replaceAll(ENT_AMP, "&");
}

export function encodeXml(value: string): string {
  return value.replaceAll("&", ENT_AMP).replaceAll("<", ENT_LT).replaceAll(">", ENT_GT).replaceAll('"', ENT_QUOT);
}

export function distribute(runs: string[], translated: string): string[] {
  if (runs.length === 0) return [];
  if (runs.length === 1) return [translated];
  const chars = [...translated];
  const weights = runs.map((run) => [...run].length);
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  const out: string[] = [];
  let cursor = 0;
  for (let index = 0; index < runs.length; index += 1) {
    if (index === runs.length - 1) {
      out.push(chars.slice(cursor).join(""));
      break;
    }
    if (weights[index] === 0) {
      out.push("");
      continue;
    }
    const take = Math.round((weights[index] / total) * chars.length);
    let cut = Math.min(chars.length, cursor + take);
    if (cut > cursor && cut < chars.length) {
      let snapped = -1;
      for (let probe = cut; probe >= Math.max(cursor, cut - 8); probe -= 1) {
        if (chars[probe] === " ") {
          snapped = probe;
          break;
        }
      }
      if (snapped < 0) {
        for (let probe = cut; probe <= Math.min(chars.length, cut + 8); probe += 1) {
          if (chars[probe] === " ") {
            snapped = probe;
            break;
          }
        }
      }
      if (snapped >= 0) cut = snapped;
    }
    out.push(chars.slice(cursor, cut).join(""));
    cursor = cut;
  }
  return out;
}

export function splitProse(text: string, max = 3200): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    if (text.length - start <= max) {
      parts.push(text.slice(start));
      break;
    }
    let cut = text.lastIndexOf("\n\n", start + max);
    if (cut < start + max * 0.4) cut = text.lastIndexOf("\n", start + max);
    if (cut < start + max * 0.4) cut = text.lastIndexOf(". ", start + max);
    if (cut < start + max * 0.4) cut = start + max;
    else if (text[cut] === ".") cut += 1;
    if (cut <= start) cut = Math.min(text.length, start + max);
    parts.push(text.slice(start, cut));
    start = cut;
  }
  return parts;
}

export function clampRange(pageCount: number, from: number, to: number): { start: number; end: number } {
  const total = Math.max(0, pageCount);
  if (total === 0) return { start: 1, end: 0 };
  const start = Math.min(total, Math.max(1, Math.floor(from) || 1));
  let end = Math.min(total, Math.max(start, Math.floor(to) || start));
  if (end - start + 1 > MAX_PAGES) end = start + MAX_PAGES - 1;
  return { start, end };
}

export function parseGlossary(raw: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const line of raw.split(/\n/)) {
    const index = line.indexOf("=");
    if (index < 0) continue;
    const source = line.slice(0, index).trim();
    const target = line.slice(index + 1).trim();
    if (source && target) pairs.push([source, target]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs;
}

export function applyGlossary(text: string, pairs: [string, string][]): { text: string; restores: [string, string][] } {
  let next = text;
  const restores: [string, string][] = [];
  pairs.forEach(([source, target], index) => {
    if (!next.includes(source)) return;
    const token = `⟦G${index}⟧`;
    next = next.split(source).join(token);
    restores.push([token, target]);
  });
  return { text: next, restores };
}

export function decodeBuffer(data: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(data.subarray(0, 240));
  const match = head.match(/encoding\s*=\s*["']([^"']+)["']/i);
  const label = (match?.[1] || "utf-8").toLowerCase().replaceAll("_", "-");
  try {
    return new TextDecoder(label === "utf8" ? "utf-8" : label).decode(data);
  } catch {
    try {
      return new TextDecoder("windows-1251").decode(data);
    } catch {
      return new TextDecoder("utf-8").decode(data);
    }
  }
}

export function ensureUtf8Declaration(xml: string): string {
  if (/^\s*<\?xml/i.test(xml)) {
    if (/encoding\s*=/i.test(xml)) {
      return xml.replace(/encoding\s*=\s*["'][^"']+["']/i, 'encoding="UTF-8"');
    }
    return xml.replace(/^\s*<\?xml([^?]*)\?>/i, '<?xml$1 encoding="UTF-8"?>');
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`;
}

export function maskElements(xml: string, tagNames: string[]): { xml: string; masks: string[] } {
  let out = xml;
  const masks: string[] = [];
  for (const tag of tagNames) {
    const pattern = new RegExp(`(<${tag}\\b[^>]*>)([\\s\\S]*?)(</${tag}>)`, "gi");
    out = out.replace(pattern, (_match, open: string, inner: string, close: string) => {
      const token = `\u0001#${masks.length}#\u0001`;
      masks.push(inner);
      return `${open}${token}${close}`;
    });
  }
  return { xml: out, masks };
}

export function unmask(xml: string, masks: string[]): string {
  return xml.replace(/\u0001#(\d+)#\u0001/g, (_match, index: string) => masks[Number(index)] ?? "");
}

type Run = { start: number; end: number; text: string };
type Slot = { joined: string; runs: Run[] };

function boundaryOk(char: string | undefined): boolean {
  return char === ">" || char === "/" || char === " " || char === "\n" || char === "\r" || char === "\t";
}

function collectRuns(xml: string, from: number, to: number, textTag: string): Run[] {
  const runs: Run[] = [];
  const openToken = `<${textTag}`;
  const closeToken = `</${textTag}>`;
  let cursor = from;
  while (cursor < to) {
    const start = xml.indexOf(openToken, cursor);
    if (start < 0 || start >= to) break;
    if (!boundaryOk(xml[start + openToken.length])) {
      cursor = start + openToken.length;
      continue;
    }
    const openEnd = xml.indexOf(">", start);
    if (openEnd < 0 || openEnd >= to) break;
    if (xml[openEnd - 1] === "/") {
      cursor = openEnd + 1;
      continue;
    }
    const close = xml.indexOf(closeToken, openEnd + 1);
    if (close < 0 || close > to) break;
    runs.push({ start: openEnd + 1, end: close, text: decodeXml(xml.slice(openEnd + 1, close)) });
    cursor = close + closeToken.length;
  }
  return runs;
}

export async function rewriteContainers(
  xml: string,
  container: string,
  textTag: string,
  translate: StringTranslator,
): Promise<string> {
  const slots: Slot[] = [];
  const openToken = `<${container}`;
  const closeToken = `</${container}>`;
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf(openToken, cursor);
    if (start < 0) break;
    if (!boundaryOk(xml[start + openToken.length])) {
      cursor = start + openToken.length;
      continue;
    }
    const openEnd = xml.indexOf(">", start);
    if (openEnd < 0) break;
    if (xml[openEnd - 1] === "/") {
      cursor = openEnd + 1;
      continue;
    }
    const close = xml.indexOf(closeToken, openEnd + 1);
    if (close < 0) break;
    const runs = collectRuns(xml, openEnd + 1, close, textTag);
    const joined = runs.map((run) => run.text).join("");
    if (runs.length > 0 && needsTranslation(joined)) slots.push({ joined, runs });
    cursor = close + closeToken.length;
  }
  if (slots.length === 0) return xml;
  const translated = await translate(slots.map((slot) => slot.joined));
  const edits: { start: number; end: number; text: string }[] = [];
  slots.forEach((slot, index) => {
    const full = align(slot.joined, translated[index] ?? slot.joined);
    const parts = distribute(
      slot.runs.map((run) => run.text),
      full,
    );
    slot.runs.forEach((run, runIndex) => {
      const next = parts[runIndex] ?? "";
      if (next !== run.text) edits.push({ start: run.start, end: run.end, text: encodeXml(next) });
    });
  });
  edits.sort((a, b) => b.start - a.start);
  let out = xml;
  for (const edit of edits) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

export async function rewriteLooseText(xml: string, translate: StringTranslator): Promise<string> {
  const masked = maskElements(xml, ["office:binary-data", "binary", "w:binData"]);
  const found: { start: number; end: number; text: string }[] = [];
  const pattern = />([^<]+)</g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(masked.xml))) {
    const raw = match[1];
    const text = decodeXml(raw);
    if (!needsTranslation(text) || looksBinary(text) || raw.includes("\u0001#")) continue;
    found.push({ start: match.index + 1, end: match.index + 1 + raw.length, text });
  }
  if (found.length === 0) return xml;
  const translated = await translate(found.map((item) => item.text));
  let out = masked.xml;
  for (let index = found.length - 1; index >= 0; index -= 1) {
    const item = found[index];
    out = out.slice(0, item.start) + encodeXml(align(item.text, translated[index] ?? item.text)) + out.slice(item.end);
  }
  return unmask(out, masked.masks);
}

export function decodeLatin1(data: Uint8Array): string {
  const parts: string[] = [];
  const size = 0x8000;
  for (let offset = 0; offset < data.length; offset += size) {
    parts.push(String.fromCharCode(...data.subarray(offset, Math.min(data.length, offset + size))));
  }
  return parts.join("");
}

export function encodeLatin1(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) out[index] = value.charCodeAt(index) & 255;
  return out;
}

export function extensionOf(name: string): string {
  const clean = name.toLowerCase().trim();
  if (clean.endsWith(".fb2.zip")) return "fb2.zip";
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1) : "";
}

export function translatedName(filename: string, ext: string): string {
  const base = filename.replace(/\.fb2\.zip$/i, "").replace(/\.[^.]+$/, "") || "document";
  return `${base}.translated.${ext}`;
}

export function toBlob(data: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy], { type: mime });
}
