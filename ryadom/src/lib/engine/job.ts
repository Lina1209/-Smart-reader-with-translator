import type { Kind } from "@/lib/engine/kinds";
import { previewPathPrefix } from "@/lib/preview-path-prefix";

export const PAGE_BLOCK = 24;
export const CHAR_BLOCK = 36_000;
export const VIEW_LINES = 18;

export type OcrState = "text" | "pending" | "done" | "failed";

export type LineBox = {
  text: string;
  translation: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  misses?: number;
};

export type Sheet = {
  index: number;
  visual: boolean;
  ocr: OcrState;
  width: number;
  height: number;
  asset?: string;
  error?: string;
  lines: LineBox[];
};

export type BlockNote = { at: number; label: string };

export type JobMeta = {
  id: string;
  fileKey: string;
  filename: string;
  kind: Kind;
  source: string;
  target: string;
  ocr: string;
  glossary: string;
  fromPage: number;
  toPage: number;
  totalPages: number;
  sheets: Sheet[];
  blocks: BlockNote[];
  createdAt: number;
  updatedAt: number;
};

export function isVisualKind(kind: Kind): boolean {
  return kind === "pdf" || kind === "image" || kind === "comic";
}

export function rooted(path: string): string {
  if (typeof window === "undefined") return path;
  const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
  return `${prefix}${path}`;
}

export function lineNeeds(line: LineBox): boolean {
  return /\p{L}/u.test(line.text);
}

export function sheetDone(sheet: Sheet): boolean {
  if (sheet.ocr === "pending") return false;
  if (sheet.ocr === "failed") return true;
  return sheet.lines.every((line) => !lineNeeds(line) || line.translation !== null);
}

export function countUnits(sheets: Sheet[]): { total: number; done: number; pages: number; pagesDone: number } {
  let total = 0;
  let done = 0;
  let pagesDone = 0;
  for (const sheet of sheets) {
    if (sheetDone(sheet)) pagesDone += 1;
    for (const line of sheet.lines) {
      if (!lineNeeds(line)) continue;
      total += 1;
      if (line.translation !== null) done += 1;
    }
  }
  return { total, done, pages: sheets.length, pagesDone };
}

export function blockSize(kind: Kind): number {
  return isVisualKind(kind) ? PAGE_BLOCK : 70;
}

export function blockStats(meta: JobMeta): { size: number; finished: number; total: number; current: number } {
  const units = countUnits(meta.sheets);
  const size = blockSize(meta.kind);
  const basis = isVisualKind(meta.kind) ? Math.max(units.pages, 1) : Math.max(units.total, 1);
  const total = Math.max(1, Math.ceil(basis / size));
  const finished = Math.min(total, Math.floor((isVisualKind(meta.kind) ? units.pagesDone : units.done) / size));
  const current = Math.min(total, finished + (units.done > 0 || units.pagesDone > 0 ? 1 : 1));
  return { size, finished, total, current: units.total > 0 && units.done >= units.total ? total : current };
}

export async function fileKeyOf(file: File): Promise<string> {
  const head = await file.slice(0, 128 * 1024).arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", head);
  const hex = [...new Uint8Array(digest)].slice(0, 8).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex}-${file.size}`;
}

export function jobIdOf(fileKey: string, source: string, target: string, ocr: string, from: number, to: number): string {
  return `${fileKey}|${source}|${target}|${ocr}|${from}|${to}`;
}
