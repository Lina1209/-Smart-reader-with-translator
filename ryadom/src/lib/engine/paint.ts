import type { LineBox } from "@/lib/engine/job";
import { lineNeeds, rooted } from "@/lib/engine/job";

let fontsReady: Promise<void> | null = null;

export function ensureReaderFonts(): Promise<void> {
  if (typeof document === "undefined") return Promise.resolve();
  if (!fontsReady) {
    fontsReady = (async () => {
      const faces = [
        new FontFace("Reader Sans", `url(${rooted("/fonts/noto-sans-latin-400-normal.woff")})`, { unicodeRange: "U+0000-00FF" }),
        new FontFace("Reader Sans", `url(${rooted("/fonts/noto-sans-latin-ext-400-normal.woff")})`, { unicodeRange: "U+0100-024F" }),
        new FontFace("Reader Sans", `url(${rooted("/fonts/noto-sans-cyrillic-400-normal.woff")})`, { unicodeRange: "U+0400-04FF" }),
        new FontFace("Reader Sans", `url(${rooted("/fonts/noto-sans-cyrillic-ext-400-normal.woff")})`, { unicodeRange: "U+0500-052F" }),
      ];
      await Promise.all(faces.map((face) => face.load().catch(() => face)));
      for (const face of faces) {
        try {
          document.fonts.add(face);
        } catch {
          /* a missing face still leaves the next one */
        }
      }
    })();
  }
  return fontsReady;
}

function sample(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): [number, number, number] {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const points = [
    [x + w / 2, y - 3],
    [x - 3, y + h / 2],
    [x + w + 3, y + h / 2],
    [x + 4, y + h + 3],
    [3, 3],
    [width - 4, 4],
  ];
  const colors: [number, number, number][] = [];
  for (const [px, py] of points) {
    const ix = Math.max(0, Math.min(width - 1, Math.round(px)));
    const iy = Math.max(0, Math.min(height - 1, Math.round(py)));
    const pixel = ctx.getImageData(ix, iy, 1, 1).data;
    colors.push([pixel[0], pixel[1], pixel[2]]);
  }
  colors.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  return colors[Math.floor(colors.length / 2)] ?? [248, 244, 236];
}

function ink(rgb: [number, number, number]): string {
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return lum > 0.62 ? "#1b1714" : "#f6f1e6";
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [text];
  const lines: string[] = [];
  let current = words[0] ?? "";
  for (const word of words.slice(1)) {
    const attempt = `${current} ${word}`;
    if (ctx.measureText(attempt).width <= maxWidth) current = attempt;
    else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

export function paintPage(ctx: CanvasRenderingContext2D, lines: LineBox[], rtl: boolean): void {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const paints = lines
    .filter((line) => line.translation && lineNeeds(line))
    .map((line) => {
      const x = line.x * width;
      const y = line.y * height;
      const w = Math.max(4, line.w * width);
      const h = Math.max(8, line.h * height);
      return { x, y, w, h, bg: sample(ctx, x, y, w, h), text: line.translation ?? "" };
    });
  for (const paint of paints) {
    const growX = Math.min(6, paint.w * 0.03);
    const growY = Math.min(4, paint.h * 0.08);
    ctx.fillStyle = `rgb(${paint.bg[0]}, ${paint.bg[1]}, ${paint.bg[2]})`;
    ctx.fillRect(paint.x - growX, paint.y - growY, paint.w + growX * 2, paint.h + growY * 2);
    ctx.fillStyle = ink(paint.bg);
    ctx.direction = rtl ? "rtl" : "ltr";
    ctx.textAlign = rtl ? "right" : "left";
    ctx.textBaseline = "middle";
    const pad = Math.max(1, paint.h * 0.08);
    const maxWidth = Math.max(4, paint.w - pad * 2);
    let size = Math.max(8, paint.h * 0.78);
    ctx.font = `${size}px "Reader Sans", "Noto Sans", sans-serif`;
    let rows = wrap(ctx, paint.text, maxWidth);
    while (size > 7 && rows.length * size > paint.h * 0.96) {
      size -= 0.5;
      ctx.font = `${size}px "Reader Sans", "Noto Sans", sans-serif`;
      rows = wrap(ctx, paint.text, maxWidth);
      if (rows.length > 3) break;
    }
    const block = rows.length * size;
    let cursor = paint.y + (paint.h - block) / 2 + size / 2;
    const anchor = rtl ? paint.x + paint.w - pad : paint.x + pad;
    for (const row of rows) {
      ctx.fillText(row, anchor, cursor, maxWidth);
      cursor += size;
    }
  }
}

export async function canvasBlob(canvas: HTMLCanvasElement, mime: string, quality = 0.84): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  if (blob) return blob;
  const fallback = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!fallback) throw new Error("Не удалось собрать страницу.");
  return fallback;
}

export function copyCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.drawImage(source, 0, 0);
  return canvas;
}

export function blit(target: HTMLCanvasElement, source: HTMLCanvasElement): void {
  target.width = source.width;
  target.height = source.height;
  const ctx = target.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(source, 0, 0);
}
