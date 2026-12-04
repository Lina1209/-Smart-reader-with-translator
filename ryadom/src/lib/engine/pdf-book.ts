import { clampRange, needsTranslation } from "@/lib/engine/text-utils";
import type { Sheet } from "@/lib/engine/job";

type Pdfjs = typeof import("pdfjs-dist");
type PdfDoc = import("pdfjs-dist").PDFDocumentProxy;

let library: Promise<Pdfjs> | null = null;
const docs = new Map<string, Promise<PdfDoc>>();

async function pdfjs(): Promise<Pdfjs> {
  if (!library) {
    library = (async () => {
      const lib = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    })();
  }
  return library;
}

export async function loadPdf(bytes: ArrayBuffer, key: string): Promise<PdfDoc> {
  const cached = docs.get(key);
  if (cached) return cached;
  const pending = (async () => {
    const lib = await pdfjs();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(new Uint8Array(bytes));
    try {
      return await lib.getDocument({ data: copy, disableAutoFetch: true, disableStream: true }).promise;
    } catch (error) {
      docs.delete(key);
      const message = error instanceof Error ? error.message : "";
      if (/password/i.test(message)) throw new Error("PDF защищён паролем. Снимите защиту и откройте снова.");
      throw new Error("Не удалось открыть PDF.");
    }
  })();
  docs.set(key, pending);
  return pending;
}

export async function pdfPageCount(bytes: ArrayBuffer, key: string): Promise<number> {
  const doc = await loadPdf(bytes, key);
  return doc.numPages;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export async function extractPdf(bytes: ArrayBuffer, key: string, from: number, to: number, onProgress?: (message: string) => void): Promise<{ sheets: Sheet[]; total: number }> {
  const doc = await loadPdf(bytes, key);
  const range = clampRange(doc.numPages, from, to);
  const sheets: Sheet[] = [];
  for (let number = range.start; number <= range.end; number += 1) {
    if ((number - range.start) % 8 === 0) onProgress?.(`Читаю страницу ${number} из ${range.end}`);
    const page = await doc.getPage(number);
    const view = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    type Raw = { str: string; x: number; y: number; w: number; h: number };
    const raw: Raw[] = [];
    for (const item of content.items) {
      if (!("str" in item) || typeof item.str !== "string") continue;
      const text = item.str;
      if (!needsTranslation(text)) continue;
      const transform = item.transform;
      const x = asNumber(transform[4]);
      const y = asNumber(transform[5]);
      const h = Math.max(asNumber(item.height), Math.hypot(asNumber(transform[2]), asNumber(transform[3])), 8);
      const w = Math.max(asNumber(item.width), h * 0.4);
      raw.push({ str: text, x, y, w, h });
    }
    page.cleanup();
    const letters = raw.reduce((sum, item) => sum + item.str.length, 0);
    const scan = letters < 30;
    const lines = scan ? [] : groupLines(raw, view);
    sheets.push({
      index: number,
      visual: true,
      ocr: scan ? "pending" : "text",
      width: view.width,
      height: view.height,
      lines,
    });
  }
  onProgress?.("");
  return { sheets, total: doc.numPages };
}

function groupLines(
  raw: { str: string; x: number; y: number; w: number; h: number }[],
  view: { width: number; height: number; convertToViewportPoint: (x: number, y: number) => Array<number> },
): Sheet["lines"] {
  const sorted = [...raw].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: typeof sorted[] = [];
  for (const item of sorted) {
    const group = groups[groups.length - 1];
    const head = group?.[0];
    if (head && Math.abs(head.y - item.y) <= Math.max(2, head.h * 0.45)) group.push(item);
    else groups.push([item]);
  }
  const lines: Sheet["lines"] = [];
  for (const group of groups) {
    group.sort((a, b) => a.x - b.x);
    let text = "";
    for (let index = 0; index < group.length; index += 1) {
      const item = group[index];
      const prev = group[index - 1];
      if (prev) {
        const gap = item.x - (prev.x + prev.w);
        if (gap > Math.max(1.5, prev.h * 0.18)) text += " ";
      }
      text += item.str;
    }
    const clean = text.replace(/[ \t]+\n/g, " ").replace(/[ \t]{2,}/g, " ").trim();
    if (!needsTranslation(clean)) continue;
    const minX = Math.min(...group.map((item) => item.x));
    const maxX = Math.max(...group.map((item) => item.x + item.w));
    const height = Math.max(...group.map((item) => item.h));
    const baseline = Math.max(...group.map((item) => item.y));
    const left = view.convertToViewportPoint(minX, baseline);
    const right = view.convertToViewportPoint(maxX, baseline);
    const x = Math.min(left[0] ?? 0, right[0] ?? 0);
    const width = Math.max(height, Math.abs((right[0] ?? 0) - (left[0] ?? 0)));
    const top = (left[1] ?? 0) - height * 0.92;
    lines.push({
      text: clean,
      translation: null,
      x: clamp01(x / view.width),
      y: clamp01(top / view.height),
      w: clamp01(width / view.width),
      h: clamp01((height * 1.25) / view.height),
    });
  }
  return lines;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export async function renderPdfCanvas(doc: PdfDoc, pageNumber: number, targetWidth: number): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2.4, Math.max(0.6, targetWidth / Math.max(1, base.width)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return canvas;
}
