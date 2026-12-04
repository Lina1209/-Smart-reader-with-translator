import type { LineBox } from "@/lib/engine/job";
import { lineNeeds, rooted } from "@/lib/engine/job";
import { needsTranslation } from "@/lib/engine/text-utils";
import { readScan } from "@/lib/translate.functions";

type TessLine = { text?: string; confidence?: number; bbox?: { x0: number; y0: number; x1: number; y1: number } };
type TessBlock = { paragraphs?: { lines?: TessLine[] }[] };

let worker: import("tesseract.js").Worker | null = null;
let workerLang = "";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function boxesFromLines(lines: TessLine[], width: number, height: number): LineBox[] {
  const out: LineBox[] = [];
  for (const line of lines) {
    const text = (line.text ?? "").replace(/\s+/g, " ").trim();
    if (!needsTranslation(text) || (line.confidence ?? 100) < 35 || !line.bbox) continue;
    const { x0, y0, x1, y1 } = line.bbox;
    out.push({
      text,
      translation: null,
      x: clamp(x0 / width),
      y: clamp(y0 / height),
      w: clamp(Math.max(1, x1 - x0) / width),
      h: clamp(Math.max(1, y1 - y0) / height),
    });
  }
  return out;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

async function tesseractLines(canvas: HTMLCanvasElement, lang: string): Promise<LineBox[] | null> {
  try {
    const mod = await import("tesseract.js");
    const createWorker = mod.createWorker ?? (mod as unknown as { default?: typeof mod }).default?.createWorker;
    if (!createWorker) return null;
    if (!worker) {
      worker = await createWorker(lang, 1, {
        workerPath: rooted("/vendor/tesseract-worker.min.js"),
        corePath: rooted("/vendor/core"),
        workerBlobURL: false,
      });
      workerLang = lang;
      await worker.setParameters({ tessedit_pageseg_mode: "3" as import("tesseract.js").PSM });
    } else if (workerLang !== lang) {
      await worker.reinitialize(lang);
      workerLang = lang;
    }
    const result = await worker.recognize(canvas);
    const blocks = (result.data.blocks ?? []) as TessBlock[];
    const lines = blocks.flatMap((block) => (block.paragraphs ?? []).flatMap((paragraph) => paragraph.lines ?? []));
    return boxesFromLines(lines, canvas.width, canvas.height);
  } catch {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        /* already gone */
      }
      worker = null;
      workerLang = "";
    }
    return null;
  }
}

function looksPrinted(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return true;
  let min = 255;
  let max = 0;
  const stepY = Math.max(1, Math.floor(canvas.height / 28));
  const stepX = Math.max(16, Math.floor(canvas.width / 40) * 4);
  for (let y = 0; y < canvas.height; y += stepY) {
    const row = ctx.getImageData(0, y, canvas.width, 1).data;
    for (let x = 0; x < row.length; x += stepX) {
      const lum = row[x] * 0.3 + row[x + 1] * 0.59 + row[x + 2] * 0.11;
      if (lum < min) min = lum;
      if (lum > max) max = lum;
    }
  }
  return max - min > 22;
}

async function shrink(canvas: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const max = 1280;
  if (canvas.width <= max) return canvas;
  const scale = max / canvas.width;
  const next = document.createElement("canvas");
  next.width = max;
  next.height = Math.max(1, Math.floor(canvas.height * scale));
  const ctx = next.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(canvas, 0, 0, next.width, next.height);
  return next;
}

async function visionLines(canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<LineBox[]> {
  const small = await shrink(canvas);
  const blob = await new Promise<Blob | null>((resolve) => small.toBlob(resolve, "image/jpeg", 0.62));
  if (!blob) return [];
  const dataUrl = await blobToDataUrl(blob);
  const response = await readScan({ data: { image: dataUrl }, signal });
  if (!response.ok) throw new Error(response.error);
  return response.lines
    .map((line) => ({
      text: line.text.replace(/\s+/g, " ").trim(),
      translation: null,
      x: clamp(line.x),
      y: clamp(line.y),
      w: clamp(line.w),
      h: clamp(line.h),
    }))
    .filter((line) => lineNeeds(line) && line.w > 0.01 && line.h > 0.005);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Не удалось подготовить скан"));
    reader.readAsDataURL(blob);
  });
}

export async function recognizeCanvas(canvas: HTMLCanvasElement, lang: string, signal?: AbortSignal): Promise<LineBox[]> {
  if (signal?.aborted) throw new DOMException("Остановлено", "AbortError");
  const local = await withTimeout(tesseractLines(canvas, lang), 55_000).catch(() => null);
  if (local && (local.length > 0 || !looksPrinted(canvas))) return local;
  try {
    const remote = await visionLines(canvas, signal);
    if (remote.length > 0) return remote;
    return local ?? [];
  } catch (error) {
    if (local) return local;
    throw error instanceof Error ? error : new Error("Скан не распознан");
  }
}
