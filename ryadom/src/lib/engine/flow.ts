import type { Kind } from "@/lib/engine/kinds";
import { mimeFor, outputExtension } from "@/lib/engine/kinds";
import { translateCaptions, translateCsv, translateJson, translateMarkup, detectDelimiter, extractLegacyText } from "@/lib/engine/markup";
import { rewriteRtf } from "@/lib/engine/rtf";
import { decodeBuffer, decodeLatin1, encodeLatin1, extensionOf, toBlob, type StringTranslator } from "@/lib/engine/text-utils";
import { buildSimpleDocx, translateEpub, translateOfficeZip, translateSpreadsheet97 } from "@/lib/engine/zip-docs";

type Piece = { text: string; live: boolean };

function paragraphs(source: string): string[] {
  if (!source) return [];
  return source.split(/\n{2,}/);
}

function markdownPieces(source: string): Piece[] {
  const pieces: Piece[] = [];
  const fence = /```[\s\S]*?```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  const push = (chunk: string, live: boolean) => {
    if (!chunk) return;
    if (!live) {
      pieces.push({ text: chunk, live: false });
      return;
    }
    for (const part of paragraphs(chunk)) pieces.push({ text: part, live: true });
  };
  while ((match = fence.exec(source))) {
    push(source.slice(last, match.index), true);
    push(match[0], false);
    last = match.index + match[0].length;
  }
  push(source.slice(last), true);
  return pieces.filter((piece) => piece.text.length > 0);
}

async function applyFb2(data: Uint8Array, filename: string, translate: StringTranslator): Promise<Blob> {
  const zipped = extensionOf(filename) === "fb2.zip" || (data[0] === 0x50 && data[1] === 0x4b);
  if (!zipped) {
    const next = await translateMarkup(decodeBuffer(data), translate, "fb2");
    return new Blob([next], { type: mimeFor("fb2") });
  }
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const name = Object.keys(zip.files).find((entry) => entry.toLowerCase().endsWith(".fb2") && !zip.files[entry].dir);
  const file = name ? zip.file(name) : null;
  if (!file || !name) throw new Error("В архиве нет FB2.");
  const next = await translateMarkup(decodeBuffer(await file.async("uint8array")), translate, "fb2");
  zip.file(name, next);
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return toBlob(bytes, "application/zip");
}

export async function applyFlow(data: Uint8Array, filename: string, kind: Kind, translate: StringTranslator): Promise<Blob> {
  const ext = outputExtension(filename, kind);
  if (kind === "docx" || kind === "xlsx" || kind === "pptx" || kind === "odf") {
    return translateOfficeZip(data, filename, kind, translate);
  }
  if (kind === "epub") return translateEpub(data, translate);
  if (kind === "xls") return translateSpreadsheet97(data, translate);
  if (kind === "fb2") return applyFb2(data, filename, translate);
  if (kind === "rtf") {
    const next = await rewriteRtf(decodeLatin1(data), translate);
    return toBlob(encodeLatin1(next), mimeFor("rtf"));
  }
  if (kind === "legacy-doc" || kind === "legacy-ppt") {
    const raw = extractLegacyText(data).trim();
    if (!raw) throw new Error("Старый файл Office не читается. Сохраните его как DOCX и откройте снова.");
    const parts = paragraphs(raw).filter((part) => part.trim().length > 0);
    const translated = await translate(parts);
    return buildSimpleDocx(translated);
  }
  const source = decodeBuffer(data);
  if (kind === "html") return new Blob([await translateMarkup(source, translate, "html")], { type: mimeFor(ext) });
  if (kind === "xml") return new Blob([await translateMarkup(source, translate, "xml")], { type: mimeFor("xml") });
  if (kind === "csv") {
    const delimiter = detectDelimiter(source, ext);
    return new Blob([await translateCsv(source, translate, delimiter)], { type: mimeFor(ext) });
  }
  if (kind === "json") {
    try {
      return new Blob([await translateJson(source, translate)], { type: mimeFor("json") });
    } catch {
      throw new Error("Файл JSON повреждён.");
    }
  }
  if (kind === "srt") {
    const vtt = ext === "vtt";
    return new Blob([await translateCaptions(source, translate, vtt)], { type: mimeFor(vtt ? "vtt" : "srt") });
  }
  if (kind === "md") {
    const pieces = markdownPieces(source);
    const live = pieces.filter((piece) => piece.live);
    const translated = live.length ? await translate(live.map((piece) => piece.text)) : [];
    let cursor = 0;
    const joined = pieces
      .map((piece) => {
        if (!piece.live) return piece.text;
        const next = translated[cursor] ?? piece.text;
        cursor += 1;
        return next;
      })
      .join(source.includes("\r\n") ? "\r\n\r\n" : "\n\n");
    return new Blob([joined], { type: mimeFor("md") });
  }
  const parts = paragraphs(source);
  const translated = parts.length ? await translate(parts) : [];
  const sep = source.includes("\r\n") ? "\r\n\r\n" : "\n\n";
  return new Blob([translated.join(sep)], { type: mimeFor("txt") });
}

export async function collectFlow(data: Uint8Array, filename: string, kind: Kind): Promise<string[]> {
  const units: string[] = [];
  const record: StringTranslator = async (items) => {
    units.push(...items);
    return items.slice();
  };
  await applyFlow(data, filename, kind, record);
  return units;
}
