import type { JobMeta, LineBox, Sheet } from "@/lib/engine/job";
import { CHAR_BLOCK, PAGE_BLOCK, isVisualKind, lineNeeds, sheetDone } from "@/lib/engine/job";
import { recognizeCanvas } from "@/lib/engine/ocr-page";
import { loadPdf, renderPdfCanvas } from "@/lib/engine/pdf-book";
import { drawBytes, sheetImage } from "@/lib/engine/pictures";
import { translateBatch } from "@/lib/translate.functions";
import { align, applyGlossary, parseGlossary, splitProse } from "@/lib/engine/text-utils";
import { resolveOcr } from "@/lib/engine/languages";

export class StopError extends Error {
  reason: "quota" | "error" | "paused";
  constructor(reason: "quota" | "error" | "paused", message: string) {
    super(message);
    this.reason = reason;
  }
}

export type BlockHooks = {
  bytes: ArrayBuffer;
  signal: AbortSignal;
  onStatus: (message: string) => void;
  persist: () => Promise<void>;
};

function soak(sheets: Sheet[]): void {
  const known = new Map<string, string>();
  for (const sheet of sheets) {
    for (const line of sheet.lines) {
      if (line.translation !== null) known.set(line.text, line.translation);
    }
  }
  for (const sheet of sheets) {
    for (const line of sheet.lines) {
      if (line.translation === null && known.has(line.text)) line.translation = known.get(line.text) ?? null;
    }
  }
}

function assign(sheets: Sheet[], text: string, translation: string): void {
  for (const sheet of sheets) {
    for (const line of sheet.lines) {
      if (line.translation === null && line.text === text) line.translation = translation;
    }
  }
}

async function requestBatch(items: string[], meta: JobMeta, signal: AbortSignal): Promise<string[]> {
  if (signal.aborted) throw new StopError("paused", "Остановлено. Уже переведённое сохранено.");
  try {
    const response = await translateBatch({ data: { items, source: meta.source, target: meta.target }, signal });
    if (!response.ok) {
      const quota = /квот|слишком много|429|quota|rate|credit|billing/i.test(response.error);
      throw new StopError(quota ? "quota" : "error", response.error);
    }
    if (response.translations.length !== items.length) throw new StopError("error", "Переводчик вернул неполный ответ.");
    return response.translations;
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      throw new StopError("paused", "Остановлено. Уже переведённое сохранено.");
    }
    if (error instanceof StopError) throw error;
    throw new StopError("error", error instanceof Error ? error.message : "Не удалось связаться с переводчиком.");
  }
}

async function translateText(text: string, meta: JobMeta, signal: AbortSignal): Promise<string> {
  const pairs = parseGlossary(meta.glossary);
  const masked = applyGlossary(text, pairs);
  const parts = splitProse(masked.text, 2400).filter((part) => part.length > 0);
  const out: string[] = [];
  let cursor = 0;
  while (cursor < parts.length) {
    let next = cursor;
    let chars = 0;
    while (next < parts.length && next - cursor < 8 && chars + parts[next].length <= 7000) {
      chars += parts[next].length;
      next += 1;
    }
    if (next === cursor) next = cursor + 1;
    const slice = parts.slice(cursor, next);
    const translated = await requestBatch(slice, meta, signal);
    out.push(...translated.map((item, index) => align(slice[index] ?? "", item)));
    cursor = next;
  }
  let joined = out.join("");
  for (const [token, value] of masked.restores) joined = joined.split(token).join(value);
  return joined || text;
}

async function ocrSheet(meta: JobMeta, sheet: Sheet, hooks: BlockHooks): Promise<void> {
  hooks.onStatus(`Распознаю скан, страница ${sheet.index}…`);
  try {
    let canvas: HTMLCanvasElement;
    if (meta.kind === "pdf") {
      const doc = await loadPdf(hooks.bytes, meta.fileKey);
      canvas = await renderPdfCanvas(doc, sheet.index, 1500);
    } else if (meta.kind === "image" || meta.kind === "comic") {
      const bytes = await sheetImage(hooks.bytes, meta.kind, meta.fileKey, sheet);
      canvas = await drawBytes(bytes, 1500);
    } else return;
    const lang = resolveOcr(meta.source, meta.ocr);
    const lines = await recognizeCanvas(canvas, lang, hooks.signal);
    sheet.lines = lines;
    sheet.ocr = "done";
    sheet.error = undefined;
  } catch (error) {
    if (error instanceof StopError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") throw new StopError("paused", "Остановлено. Уже переведённое сохранено.");
    const message = error instanceof Error ? error.message : "Скан не распознан";
    if (/квот|слишком много|429|quota|rate/i.test(message)) throw new StopError("quota", message);
    sheet.ocr = "failed";
    sheet.error = message;
  }
}

function pendingIn(sheets: Sheet[]): LineBox[] {
  const lines: LineBox[] = [];
  for (const sheet of sheets) {
    if (sheet.ocr === "pending" || sheet.ocr === "failed") continue;
    for (const line of sheet.lines) {
      if (line.translation === null && lineNeeds(line)) lines.push(line);
    }
  }
  return lines;
}

export async function runBlock(meta: JobMeta, hooks: BlockHooks): Promise<"done" | "block" | "quota" | "paused" | "error"> {
  const before = meta.sheets.reduce((sum, sheet) => sum + sheet.lines.filter((line) => line.translation !== null).length, 0);
  soak(meta.sheets);
  const visual = isVisualKind(meta.kind);
  const incomplete = meta.sheets.filter((sheet) => !sheetDone(sheet));
  if (incomplete.length === 0 && pendingIn(meta.sheets).length === 0) return "done";

  const chosen: Sheet[] = [];
  let chars = 0;
  for (const sheet of incomplete) {
    if (visual && chosen.length >= PAGE_BLOCK) break;
    if (sheet.ocr === "pending") {
      await ocrSheet(meta, sheet, hooks);
      soak(meta.sheets);
      await hooks.persist();
    }
    chosen.push(sheet);
    for (const line of sheet.lines) {
      if (line.translation === null && lineNeeds(line)) chars += line.text.length;
    }
    if (chars >= CHAR_BLOCK) break;
  }

  const pending = pendingIn(chosen.length ? chosen : meta.sheets);
  const unique: string[] = [];
  const seen = new Set<string>();
  let budget = 0;
  for (const line of pending) {
    if (seen.has(line.text)) continue;
    if (unique.length > 0 && budget + line.text.length > CHAR_BLOCK) break;
    seen.add(line.text);
    unique.push(line.text);
    budget += line.text.length;
  }

  try {
    let index = 0;
    while (index < unique.length) {
      const text = unique[index];
      hooks.onStatus(`Перевожу блок · фрагмент ${index + 1} из ${unique.length}`);
      try {
        const translated = await translateText(text, meta, hooks.signal);
        assign(meta.sheets, text, translated);
      } catch (error) {
        const line = pending.find((item) => item.text === text);
        if (error instanceof StopError && error.reason === "error" && line) {
          line.misses = (line.misses ?? 0) + 1;
          if (line.misses >= 2) {
            assign(meta.sheets, text, text);
          } else {
            await hooks.persist();
            throw error;
          }
        } else {
          await hooks.persist();
          throw error;
        }
      }
      meta.updatedAt = Date.now();
      await hooks.persist();
      index += 1;
    }
  } catch (error) {
    note(meta, before);
    if (error instanceof StopError) return error.reason === "paused" ? "paused" : error.reason;
    return "error";
  }

  note(meta, before);
  const left = meta.sheets.some((sheet) => !sheetDone(sheet));
  return left ? "block" : "done";
}

function note(meta: JobMeta, before: number): void {
  const after = meta.sheets.reduce((sum, sheet) => sum + sheet.lines.filter((line) => line.translation !== null).length, 0);
  if (after <= before) return;
  const index = meta.blocks.length + 1;
  meta.blocks.push({
    at: Date.now(),
    label: `Блок ${index} · +${after - before} фрагментов · сохранено ${after}`,
  });
  meta.updatedAt = Date.now();
}

export function retryScans(meta: JobMeta): number {
  let count = 0;
  for (const sheet of meta.sheets) {
    if (sheet.ocr === "failed") {
      sheet.ocr = "pending";
      sheet.error = undefined;
      sheet.lines = [];
      count += 1;
    }
  }
  return count;
}
