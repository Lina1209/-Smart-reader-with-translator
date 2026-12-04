import type { Sheet } from "@/lib/engine/job";

const IMAGE = /\.(png|jpe?g|webp|gif|bmp|tif|tiff)$/i;

function natural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

async function measure(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  const blob = new Blob([Uint8Array.from(bytes)]);
  const bitmap = await createImageBitmap(blob);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

export async function extractImage(bytes: Uint8Array): Promise<Sheet[]> {
  const size = await measure(bytes);
  return [
    {
      index: 1,
      visual: true,
      ocr: "pending",
      width: size.width,
      height: size.height,
      lines: [],
    },
  ];
}

export async function extractComic(bytes: Uint8Array, onProgress?: (message: string) => void): Promise<Sheet[]> {
  const { default: JSZip } = await import("jszip");
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error("Архив комикса не читается. CBR (RAR) сохраните как CBZ.");
  }
  const names = Object.keys(zip.files)
    .filter((name) => !zip.files[name].dir && IMAGE.test(name) && !name.startsWith("__MACOSX"))
    .sort(natural);
  if (names.length === 0) throw new Error("В архиве нет страниц-картинок.");
  const sheets: Sheet[] = [];
  const limit = Math.min(names.length, 500);
  for (let index = 0; index < limit; index += 1) {
    const name = names[index];
    if (index % 5 === 0) onProgress?.(`Смотрю страницу ${index + 1} из ${limit}`);
    const file = zip.file(name);
    if (!file) continue;
    const data = await file.async("uint8array");
    const size = await measure(data);
    sheets.push({
      index: index + 1,
      visual: true,
      ocr: "pending",
      width: size.width,
      height: size.height,
      asset: name,
      lines: [],
    });
  }
  onProgress?.("");
  return sheets;
}

const comicCache = new Map<string, Map<string, Uint8Array>>();

export async function sheetImage(bytes: ArrayBuffer, kind: "image" | "comic", fileKey: string, sheet: Sheet): Promise<Uint8Array> {
  if (kind === "image" || !sheet.asset) return new Uint8Array(bytes);
  let folder = comicCache.get(fileKey);
  if (!folder) {
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes);
    folder = new Map();
    const names = Object.keys(zip.files).filter((name) => IMAGE.test(name) && !zip.files[name].dir);
    for (const name of names) {
      const file = zip.file(name);
      if (file) folder.set(name, await file.async("uint8array"));
    }
    comicCache.set(fileKey, folder);
  }
  const image = folder.get(sheet.asset);
  if (!image) throw new Error("Страница комикса не найдена.");
  return image;
}

export async function drawBytes(bytes: Uint8Array, targetWidth: number): Promise<HTMLCanvasElement> {
  const blob = new Blob([Uint8Array.from(bytes)]);
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, targetWidth / Math.max(1, bitmap.width));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
  canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Холст недоступен.");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}
