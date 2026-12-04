import { createServerFn } from "@tanstack/react-start";
import { languageLabel } from "@/lib/engine/languages";

type BatchIn = { items: string[]; source: string; target: string };
type BatchOut = { ok: true; translations: string[] } | { ok: false; error: string };

const MAX_ITEMS = 20;
const MAX_ITEM = 6000;
const MAX_CHARS = 12000;

function asText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
        return "";
      })
      .join("");
  }
  return "";
}

function parseTranslations(content: string, expected: number): string[] | null {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  let data: unknown;
  try {
    data = JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/[\[{][\s\S]*[\]}]/);
    if (!match) return null;
    try {
      data = JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const list = Array.isArray(data)
    ? data
    : record && Array.isArray(record.translations)
      ? record.translations
      : record && Array.isArray(record.items)
        ? record.items
        : null;
  if (!list || list.length !== expected || list.some((item) => typeof item !== "string")) return null;
  return list as string[];
}

async function complete(apiKey: string, body: Record<string, unknown>): Promise<Response> {
  return fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
}

export const translateBatch = createServerFn({ method: "POST" })
  .validator((input: unknown): BatchIn => {
    if (!input || typeof input !== "object") throw new Error("Некорректный запрос");
    const record = input as Record<string, unknown>;
    if (!Array.isArray(record.items) || record.items.length === 0 || record.items.length > MAX_ITEMS) {
      throw new Error("Некорректный размер фрагмента");
    }
    const items = record.items.map((item) => {
      if (typeof item !== "string" || item.length > MAX_ITEM) throw new Error("Фрагмент слишком длинный");
      return item;
    });
    const chars = items.reduce((sum, item) => sum + item.length, 0);
    if (chars > MAX_CHARS) throw new Error("Слишком длинный запрос");
    const source = typeof record.source === "string" ? record.source.slice(0, 32) : "auto";
    const target = typeof record.target === "string" ? record.target.slice(0, 32) : "ru";
    if (target === "auto") throw new Error("Выберите язык перевода");
    return { items, source, target };
  })
  .handler(async ({ data }): Promise<BatchOut> => {
    const apiKey = process.env.XAI_API_KEY;
    if (!apiKey) return { ok: false, error: "Перевод сейчас недоступен. Попробуйте позже." };

    const source = data.source === "auto" ? "the language of each fragment" : languageLabel(data.source);
    const target = languageLabel(data.target);
    const chars = data.items.reduce((sum, item) => sum + item.length, 0);
    const payload = {
      model: "grok-4.5",
      temperature: 0.2,
      max_tokens: Math.min(8192, Math.max(256, Math.ceil(chars / 2) + 128)),
      messages: [
        {
          role: "system",
          content:
            "You translate document fragments. Reply with JSON only: {\"translations\":[...]} . " +
            "The array must have the same length and order as items. " +
            "Translate each item fully. Keep numbers, URLs, emails, code, and tokens like ⟦G0⟧ or ⟦M0⟧ exactly. " +
            "Preserve line breaks inside an item. Do not merge, split, or annotate items. " +
            "If an item has no translatable words, copy it unchanged.",
        },
        {
          role: "user",
          content: JSON.stringify({ source, target, items: data.items }),
        },
      ],
    };

    const run = async (jsonMode: boolean) =>
      complete(apiKey, jsonMode ? { ...payload, response_format: { type: "json_object" } } : payload);

    try {
      let response = await run(true);
      if (response.status === 400) response = await run(false);
      if (response.status === 429 || response.status >= 500) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        response = await run(false);
      }
      if (!response.ok) {
        if (response.status === 429) return { ok: false, error: "Слишком много запросов. Подождите немного и продолжите." };
        return { ok: false, error: "Сервис перевода не ответил. Попробуйте ещё раз." };
      }
      const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const text = asText(body.choices?.[0]?.message?.content);
      const translations = parseTranslations(text, data.items.length);
      if (!translations) return { ok: false, error: "Переводчик вернул неполный ответ." };
      return { ok: true, translations };
    } catch {
      return { ok: false, error: "Не удалось связаться с переводчиком." };
    }
  });

type ScanIn = { image: string };
type ScanLine = { text: string; x: number; y: number; w: number; h: number };
type ScanOut = { ok: true; lines: ScanLine[] } | { ok: false; error: string };

function asUnit(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

export const readScan = createServerFn({ method: "POST" })
  .validator((input: unknown): ScanIn => {
    if (!input || typeof input !== "object") throw new Error("Некорректный запрос");
    const image = (input as Record<string, unknown>).image;
    if (typeof image !== "string" || !image.startsWith("data:image/") || image.length > 1_600_000) {
      throw new Error("Страница скана слишком велика");
    }
    return { image };
  })
  .handler(async ({ data }): Promise<ScanOut> => {
    const apiKey = process.env.XAI_API_KEY;
    if (!apiKey) return { ok: false, error: "Распознавание скана сейчас недоступно." };
    try {
      const response = await complete(apiKey, {
        model: "grok-4.5",
        temperature: 0,
        max_tokens: 2500,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  "OCR one scanned book page. Reply with JSON only: {\"lines\":[{\"text\":\"...\",\"x\":0,\"y\":0,\"w\":1,\"h\":0.02}]}. " +
                  "x,y,w,h are fractions of the page, y from the top, one object per visual line in reading order. " +
                  "Keep the original language. Do not translate. Skip bare page numbers. If there is no text, return {\"lines\":[]}.",
              },
              { type: "image_url", image_url: { url: data.image } },
            ],
          },
        ],
      });
      if (response.status === 429) return { ok: false, error: "Слишком много запросов. Подождите и продолжите." };
      if (!response.ok) return { ok: false, error: "Скан не распознан." };
      const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
      const text = asText(body.choices?.[0]?.message?.content);
      const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        const match = trimmed.match(/\{[\s\S]*\}/);
        if (!match) return { ok: false, error: "Скан не распознан." };
        parsed = JSON.parse(match[0]);
      }
      const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const list = record && Array.isArray(record.lines) ? record.lines : [];
      const lines: ScanLine[] = [];
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        if (typeof row.text !== "string" || !row.text.trim()) continue;
        lines.push({ text: row.text.trim(), x: asUnit(row.x), y: asUnit(row.y), w: asUnit(row.w), h: asUnit(row.h) });
      }
      return { ok: true, lines };
    } catch {
      return { ok: false, error: "Не удалось распознать скан." };
    }
  });
