import type { Kind } from "@/lib/engine/kinds";
import { mimeFor, outputExtension } from "@/lib/engine/kinds";
import { applyFlow } from "@/lib/engine/flow";
import type { JobMeta, Sheet } from "@/lib/engine/job";
import { isVisualKind } from "@/lib/engine/job";
import { isRtl } from "@/lib/engine/languages";
import { canvasBlob, ensureReaderFonts, paintPage } from "@/lib/engine/paint";
import { loadPdf, renderPdfCanvas } from "@/lib/engine/pdf-book";
import { drawBytes, sheetImage } from "@/lib/engine/pictures";
import { translatedName, toBlob, type StringTranslator } from "@/lib/engine/text-utils";

function flat(meta: JobMeta): (string | null)[] {
  return meta.sheets.flatMap((sheet) => sheet.lines.map((line) => line.translation));
}

async function paintVisual(meta: JobMeta, bytes: ArrayBuffer, sheet: Sheet, width: number): Promise<HTMLCanvasElement> {
  let canvas: HTMLCanvasElement;
  if (meta.kind === "pdf") {
    const doc = await loadPdf(bytes, meta.fileKey);
    canvas = await renderPdfCanvas(doc, sheet.index, width);
  } else {
    const image = await sheetImage(bytes, meta.kind === "comic" ? "comic" : "image", meta.fileKey, sheet);
    canvas = await drawBytes(image, width);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Не удалось собрать страницу.");
  if (sheet.lines.some((line) => line.translation)) paintPage(ctx, sheet.lines, isRtl(meta.target));
  return canvas;
}

async function exportPdf(meta: JobMeta, bytes: ArrayBuffer, onStatus: (message: string) => void): Promise<Blob> {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  for (let index = 0; index < meta.sheets.length; index += 1) {
    const sheet = meta.sheets[index];
    onStatus(`Собираю страницу ${index + 1} из ${meta.sheets.length}`);
    const canvas = await paintVisual(meta, bytes, sheet, 1500);
    const jpeg = new Uint8Array(await (await canvasBlob(canvas, "image/jpeg", 0.84)).arrayBuffer());
    const image = await out.embedJpg(jpeg);
    const page = out.addPage([Math.max(1, sheet.width), Math.max(1, sheet.height)]);
    page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const saved = await out.save();
  return toBlob(saved, mimeFor("pdf"));
}

async function exportImages(meta: JobMeta, bytes: ArrayBuffer, onStatus: (message: string) => void): Promise<Blob> {
  await ensureReaderFonts();
  if (meta.kind === "image") {
    const sheet = meta.sheets[0];
    if (!sheet) throw new Error("Нет страницы.");
    onStatus("Собираю изображение");
    const canvas = await paintVisual(meta, bytes, sheet, 2000);
    const ext = outputExtension(meta.filename, meta.kind);
    const mime = mimeFor(ext);
    return canvasBlob(canvas, mime.startsWith("image/") ? mime : "image/png", 0.92);
  }
  const { default: JSZip } = await import("jszip");
  const source = await JSZip.loadAsync(bytes);
  const out = new JSZip();
  for (let index = 0; index < meta.sheets.length; index += 1) {
    const sheet = meta.sheets[index];
    onStatus(`Собираю страницу ${index + 1} из ${meta.sheets.length}`);
    const name = sheet.asset ?? `page-${index + 1}.png`;
    const translated = sheet.lines.some((line) => line.translation);
    if (!translated) {
      const original = source.file(name);
      if (original) out.file(name, await original.async("uint8array"));
      continue;
    }
    const canvas = await paintVisual(meta, bytes, sheet, 1800);
    const blob = await canvasBlob(canvas, "image/jpeg", 0.86);
    const nextName = name.replace(/\.[^.]+$/, ".jpg");
    out.file(nextName, await blob.arrayBuffer());
  }
  const packed = await out.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return toBlob(packed, mimeFor("cbz"));
}

export async function exportBook(meta: JobMeta, bytes: ArrayBuffer, onStatus: (message: string) => void): Promise<{ blob: Blob; filename: string }> {
  await ensureReaderFonts();
  const kind: Kind = meta.kind;
  if (kind === "pdf") {
    const blob = await exportPdf(meta, bytes, onStatus);
    return { blob, filename: translatedName(meta.filename, "pdf") };
  }
  if (kind === "image" || kind === "comic") {
    const blob = await exportImages(meta, bytes, onStatus);
    const ext = kind === "comic" ? "cbz" : outputExtension(meta.filename, kind);
    return { blob, filename: translatedName(meta.filename, ext) };
  }
  onStatus("Собираю файл, оформление оригинала сохраняется");
  const values = flat(meta);
  let cursor = 0;
  const translate: StringTranslator = async (items) => {
    const out = items.map((item, index) => values[cursor + index] ?? item);
    cursor += items.length;
    return out;
  };
  const blob = await applyFlow(new Uint8Array(bytes), meta.filename, kind, translate);
  if (cursor !== values.length) {
    throw new Error("Сборка разошлась с прочитанным текстом. Откройте файл ещё раз, сохранённые блоки не стёрты.");
  }
  const ext = outputExtension(meta.filename, kind);
  return { blob, filename: translatedName(meta.filename, ext) };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function visualKind(kind: Kind): boolean {
  return isVisualKind(kind);
}
