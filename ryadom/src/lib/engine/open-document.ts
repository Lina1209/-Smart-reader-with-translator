import { detectKind, kindLabel } from "@/lib/engine/kinds";
import { collectFlow } from "@/lib/engine/flow";
import { fileKeyOf, jobIdOf, type JobMeta, type Sheet } from "@/lib/engine/job";
import { MAX_FILE_BYTES } from "@/lib/engine/text-utils";
import { loadJob } from "@/lib/engine/memory-db";
import { extractPdf } from "@/lib/engine/pdf-book";
import { extractComic, extractImage } from "@/lib/engine/pictures";

export type Opened = { meta: JobMeta; bytes: ArrayBuffer; resumed: boolean };

function flowSheets(units: string[]): Sheet[] {
  return [
    {
      index: 1,
      visual: false,
      ocr: "text",
      width: 1,
      height: 1,
      lines: units.map((text) => ({ text, translation: null, x: 0, y: 0, w: 1, h: 1 })),
    },
  ];
}

export async function openDocument(
  file: File,
  options: { source: string; target: string; ocr: string; glossary: string; from: number; to: number },
  onStatus: (message: string) => void,
): Promise<Opened> {
  if (file.size > MAX_FILE_BYTES) throw new Error("Файл больше 120 МБ. Разделите его на части.");
  const kind = detectKind(file.name);
  if (!kind) throw new Error("Этот формат пока не открывается.");
  if (options.target === "auto") throw new Error("Выберите язык перевода.");
  const from = kind === "pdf" ? options.from : 1;
  const to = kind === "pdf" ? options.to : 500;
  const fileKey = await fileKeyOf(file);
  const id = jobIdOf(fileKey, options.source, options.target, options.ocr, from, to);
  const saved = await loadJob(id).catch(() => null);
  if (saved) {
    onStatus("");
    return { meta: { ...saved.meta, glossary: options.glossary || saved.meta.glossary }, bytes: saved.bytes, resumed: true };
  }
  onStatus(`Читаю ${kindLabel(kind)}…`);
  const bytes = await file.arrayBuffer();
  const data = new Uint8Array(bytes);
  let sheets: Sheet[] = [];
  let totalPages = 1;
  if (kind === "pdf") {
    const extracted = await extractPdf(bytes, fileKey, from, to, onStatus);
    sheets = extracted.sheets;
    totalPages = extracted.total;
  } else if (kind === "image") {
    sheets = await extractImage(data);
    totalPages = 1;
  } else if (kind === "comic") {
    sheets = await extractComic(data, onStatus);
    totalPages = sheets.length;
  } else {
    const units = await collectFlow(data, file.name, kind);
    sheets = flowSheets(units);
    totalPages = 1;
  }
  if (kind !== "pdf" && kind !== "image" && kind !== "comic" && sheets.every((sheet) => sheet.lines.length === 0)) {
    throw new Error("В файле не нашлось текста для перевода.");
  }
  const now = Date.now();
  const meta: JobMeta = {
    id,
    fileKey,
    filename: file.name,
    kind,
    source: options.source,
    target: options.target,
    ocr: options.ocr,
    glossary: options.glossary,
    fromPage: kind === "pdf" ? sheets[0]?.index ?? from : 1,
    toPage: kind === "pdf" ? sheets[sheets.length - 1]?.index ?? to : sheets.length,
    totalPages,
    sheets,
    blocks: [],
    createdAt: now,
    updatedAt: now,
  };
  onStatus("");
  return { meta, bytes, resumed: false };
}
