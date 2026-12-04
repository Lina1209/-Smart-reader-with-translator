import { align, needsTranslation, type StringTranslator } from "@/lib/engine/text-utils";

const SKIP = new Set([
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "pict",
  "object",
  "datastore",
  "themedata",
  "colorschememapping",
  "latentstyles",
  "listtable",
  "listoverridetable",
  "revtbl",
  "rsidtbl",
  "generator",
  "xmlnstbl",
  "filetbl",
  "pntext",
  "pntxta",
  "pntxtb",
  "fldinst",
  "datafield",
  "xmlopen",
  "xmlclose",
  "blipuid",
  "nonshppict",
  "shppict",
]);

type Frame = { skip: boolean; uc: number; cp: string };
type Span = { start: number; end: number; decoded: string };

function cpName(code: number): string {
  if (code === 65001) return "utf-8";
  return `windows-${code}`;
}

function decodeByte(byte: number, cp: string): string {
  try {
    return new TextDecoder(cp).decode(new Uint8Array([byte]));
  } catch {
    return new TextDecoder("windows-1252").decode(new Uint8Array([byte]));
  }
}

function readControl(input: string, index: number): { word: string; num: number | null; next: number } {
  if (index >= input.length) return { word: "", num: null, next: index };
  const first = input[index];
  if (!/[A-Za-z]/.test(first)) return { word: first, num: null, next: index + 1 };
  let end = index + 1;
  while (end < input.length && /[A-Za-z]/.test(input[end])) end += 1;
  const word = input.slice(index, end);
  let num: number | null = null;
  let cursor = end;
  if (cursor < input.length && (input[cursor] === "-" || /[0-9]/.test(input[cursor]))) {
    const start = cursor;
    if (input[cursor] === "-") cursor += 1;
    const digits = cursor;
    while (cursor < input.length && /[0-9]/.test(input[cursor])) cursor += 1;
    if (cursor > digits) num = Number(input.slice(start, cursor));
  }
  if (cursor < input.length && input[cursor] === " ") cursor += 1;
  return { word: word.toLowerCase(), num, next: cursor };
}

function destinationAt(input: string, index: number): { star: boolean; word: string } {
  if (input[index] !== "\\") return { star: false, word: "" };
  if (input[index + 1] === "*") {
    let cursor = index + 2;
    if (input[cursor] === "\\") {
      const control = readControl(input, cursor + 1);
      return { star: true, word: control.word };
    }
    return { star: true, word: "" };
  }
  const control = readControl(input, index + 1);
  return { star: false, word: control.word };
}

function fromRtfUnicode(value: number): string {
  let code = value;
  if (code < 0) code += 65536;
  return String.fromCharCode(code);
}

export function extractRtfSpans(input: string): Span[] {
  const stack: Frame[] = [{ skip: false, uc: 1, cp: "windows-1252" }];
  const current = () => stack[stack.length - 1];
  const spans: Span[] = [];
  let open: Span | null = null;
  const flush = () => {
    if (open && open.decoded) spans.push(open);
    open = null;
  };
  const pushChar = (start: number, end: number, char: string) => {
    if (!open) open = { start, end, decoded: char };
    else {
      open.end = end;
      open.decoded += char;
    }
  };

  let index = 0;
  while (index < input.length) {
    const char = input[index];
    if (char === "{") {
      flush();
      const parent = current();
      const frame: Frame = { skip: parent.skip, uc: parent.uc, cp: parent.cp };
      if (!frame.skip) {
        const dest = destinationAt(input, index + 1);
        if (dest.star || SKIP.has(dest.word)) frame.skip = true;
      }
      stack.push(frame);
      index += 1;
      continue;
    }
    if (char === "}") {
      flush();
      if (stack.length > 1) stack.pop();
      index += 1;
      continue;
    }
    if (char === "\\") {
      if (input[index + 1] === "'") {
        const byte = Number.parseInt(input.slice(index + 2, index + 4), 16);
        const end = index + 4;
        if (!current().skip && Number.isFinite(byte)) pushChar(index, end, decodeByte(byte, current().cp));
        index = end;
        continue;
      }
      const control = readControl(input, index + 1);
      if (control.word === "u" && control.num !== null) {
        const end = Math.min(input.length, control.next + current().uc);
        if (!current().skip) pushChar(index, end, fromRtfUnicode(control.num));
        index = end;
        continue;
      }
      if (control.word === "\\" || control.word === "{" || control.word === "}") {
        if (!current().skip) pushChar(index, control.next, control.word);
        index = control.next;
        continue;
      }
      if (control.word === "~") {
        if (!current().skip) pushChar(index, control.next, "\u00a0");
        index = control.next;
        continue;
      }
      flush();
      if (control.word === "ansicpg" && control.num) current().cp = cpName(control.num);
      if (control.word === "uc" && control.num !== null) current().uc = control.num;
      index = control.next;
      continue;
    }
    if (!current().skip) {
      const code = input.charCodeAt(index);
      const decoded = code < 128 ? char : decodeByte(code, current().cp);
      pushChar(index, index + 1, decoded);
    }
    index += 1;
  }
  flush();
  return spans;
}

export function encodeRtfText(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\\") out += "\\\\";
    else if (char === "{") out += "\\{";
    else if (char === "}") out += "\\}";
    else if (char === "\n") out += "\\line ";
    else if (char === "\t") out += "\\tab ";
    else if (code >= 32 && code < 127) out += char;
    else {
      const signed = code > 32767 ? code - 65536 : code;
      out += `\\u${signed}?`;
    }
  }
  return out;
}

export async function rewriteRtf(input: string, translate: StringTranslator): Promise<string> {
  const spans = extractRtfSpans(input).filter((span) => needsTranslation(span.decoded));
  if (spans.length === 0) return input;
  const translated = await translate(spans.map((span) => span.decoded));
  let out = input;
  for (let index = spans.length - 1; index >= 0; index -= 1) {
    const span = spans[index];
    const next = encodeRtfText(align(span.decoded, translated[index] ?? span.decoded));
    out = out.slice(0, span.start) + next + out.slice(span.end);
  }
  return out;
}
