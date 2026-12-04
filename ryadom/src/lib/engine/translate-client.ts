import { translateBatch } from "@/lib/translate.functions";
import { align, applyGlossary, needsTranslation, parseGlossary, splitProse } from "@/lib/engine/text-utils";

export type TranslateOpts = {
  source: string;
  target: string;
  glossary: string;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
};

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Остановлено", "AbortError");
}

async function translateSlice(slice: string[], opts: TranslateOpts, attempt = 0): Promise<string[]> {
  aborted(opts.signal);
  try {
    const response = await translateBatch({
      data: { items: slice, source: opts.source, target: opts.target },
      signal: opts.signal,
    });
    if (!response.ok) throw new Error(response.error);
    if (response.translations.length !== slice.length) throw new Error("length");
    return response.translations;
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    if (slice.length === 1) {
      if (attempt < 1) return translateSlice(slice, opts, attempt + 1);
      throw error instanceof Error ? error : new Error("Не удалось перевести фрагмент");
    }
    const mid = Math.ceil(slice.length / 2);
    const left = await translateSlice(slice.slice(0, mid), opts, 0);
    const right = await translateSlice(slice.slice(mid), opts, 0);
    return [...left, ...right];
  }
}

export async function translateMany(items: string[], opts: TranslateOpts): Promise<string[]> {
  const pairs = parseGlossary(opts.glossary);
  const prepared = items.map((item) => {
    if (!needsTranslation(item)) return { parts: [item], skip: true, restores: [] as [string, string][] };
    const masked = applyGlossary(item, pairs);
    return { parts: splitProse(masked.text, 3200), skip: false, restores: masked.restores };
  });

  const unique: string[] = [];
  const indexOf = new Map<string, number>();
  const refs: { item: number; part: number; id: number }[] = [];
  prepared.forEach((entry, item) => {
    if (entry.skip) return;
    entry.parts.forEach((part, partIndex) => {
      if (!needsTranslation(part)) return;
      let id = indexOf.get(part);
      if (id === undefined) {
        id = unique.length;
        indexOf.set(part, id);
        unique.push(part);
      }
      refs.push({ item, part: partIndex, id });
    });
  });

  const translatedUnique = new Array<string>(unique.length);
  let done = 0;
  for (let cursor = 0; cursor < unique.length; ) {
    aborted(opts.signal);
    let next = cursor;
    let chars = 0;
    while (next < unique.length && next - cursor < 16 && chars + unique[next].length <= 9000) {
      chars += unique[next].length;
      next += 1;
    }
    if (next === cursor) next = cursor + 1;
    const slice = unique.slice(cursor, next);
    const out = await translateSlice(slice, opts);
    for (let index = 0; index < slice.length; index += 1) translatedUnique[cursor + index] = out[index];
    done += slice.length;
    opts.onProgress?.(done, unique.length);
    cursor = next;
  }

  const parts = prepared.map((entry) => entry.parts.slice());
  for (const ref of refs) {
    const source = prepared[ref.item].parts[ref.part];
    parts[ref.item][ref.part] = align(source, translatedUnique[ref.id] ?? source);
  }

  return prepared.map((entry, index) => {
    if (entry.skip) return items[index];
    let joined = parts[index].join("");
    for (const [token, value] of entry.restores) joined = joined.split(token).join(value);
    return joined;
  });
}
