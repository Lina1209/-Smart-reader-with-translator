import { extensionOf } from "@/lib/engine/text-utils";

export type Kind =
  | "pdf"
  | "image"
  | "comic"
  | "docx"
  | "xlsx"
  | "pptx"
  | "odf"
  | "epub"
  | "fb2"
  | "rtf"
  | "xls"
  | "legacy-doc"
  | "legacy-ppt"
  | "text"
  | "html"
  | "csv"
  | "json"
  | "srt"
  | "md"
  | "xml";

const TEXT = new Set(["txt", "log", "text"]);
const HTML = new Set(["html", "htm"]);
const CSV = new Set(["csv", "tsv"]);
const MD = new Set(["md", "markdown"]);
const SRT = new Set(["srt", "vtt"]);
const IMAGE = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"]);

export function detectKind(name: string): Kind | null {
  const ext = extensionOf(name);
  if (ext === "pdf") return "pdf";
  if (ext === "cbz" || ext === "cbr" || ext === "cb7") return "comic";
  if (ext === "zip") return "comic";
  if (IMAGE.has(ext)) return "image";
  if (ext === "docx" || ext === "docm") return "docx";
  if (ext === "xlsx" || ext === "xlsm") return "xlsx";
  if (ext === "pptx" || ext === "pptm") return "pptx";
  if (ext === "odt" || ext === "ods" || ext === "odp") return "odf";
  if (ext === "epub") return "epub";
  if (ext === "fb2" || ext === "fb2.zip") return "fb2";
  if (ext === "rtf") return "rtf";
  if (ext === "xls") return "xls";
  if (ext === "doc") return "legacy-doc";
  if (ext === "ppt") return "legacy-ppt";
  if (TEXT.has(ext)) return "text";
  if (HTML.has(ext)) return "html";
  if (CSV.has(ext)) return "csv";
  if (ext === "json") return "json";
  if (SRT.has(ext)) return "srt";
  if (MD.has(ext)) return "md";
  if (ext === "xml") return "xml";
  return null;
}

export function kindLabel(kind: Kind): string {
  const labels: Record<Kind, string> = {
    pdf: "PDF",
    image: "Изображение",
    comic: "Комикс",
    docx: "Word",
    xlsx: "Excel",
    pptx: "Презентация",
    odf: "OpenDocument",
    epub: "EPUB",
    fb2: "FB2",
    rtf: "RTF",
    xls: "Excel 97",
    "legacy-doc": "Word 97",
    "legacy-ppt": "PowerPoint 97",
    text: "Текст",
    html: "HTML",
    csv: "Таблица CSV",
    json: "JSON",
    srt: "Субтитры",
    md: "Markdown",
    xml: "XML",
  };
  return labels[kind];
}

export function kindNote(kind: Kind): string {
  switch (kind) {
    case "pdf":
      return "До 500 страниц за раз. Скан остаётся картинкой страницы: поля, рисунки и обложка на месте, текст заменяется переводом. Обычный текстовый PDF тоже переводится поверх страницы.";
    case "image":
      return "Надписи распознаются и заменяются. Фон и композиция сохраняются. GIF сохраняется как неподвижный PNG.";
    case "comic":
      return "Страницы CBZ переводятся по одной, порядок и обложка сохраняются. CBR (RAR) лучше заранее сохранить как CBZ.";
    case "docx":
      return "Переводятся абзацы, таблицы, колонтитулы и сноски. Шрифты, картинки и стили остаются в исходном файле.";
    case "xlsx":
      return "Переводится текст ячеек, подписи и диаграммы. Числа и формулы не трогаются, оформление книги сохраняется.";
    case "pptx":
      return "Переводится текст слайдов и заметок. Картинки, фон и макет остаются.";
    case "odf":
      return "Текст в документе OpenDocument заменяется, стили и изображения остаются в файле.";
    case "epub":
      return "Переводятся главы и оглавление. Обложка, CSS и картинки остаются внутри книги.";
    case "fb2":
      return "Переводятся названия, аннотация и текст. Обложка и имена авторов сохраняются.";
    case "rtf":
      return "Переводится видимый текст, разметка абзацев и вставленные рисунки остаются.";
    case "xls":
      return "Старый Excel читается целиком. Результат сохраняется как современный XLSX: текст переведён, числа на месте.";
    case "legacy-doc":
    case "legacy-ppt":
      return "Старый двоичный Office нельзя переписать без потерь. Текст извлекается и сохраняется новым документом Word.";
    default:
      return "Текстовое содержимое переводится, разметка и служебные поля остаются.";
  }
}

export const ACCEPT = [
  ".pdf",
  ".docx",
  ".docm",
  ".doc",
  ".xlsx",
  ".xlsm",
  ".xls",
  ".pptx",
  ".pptm",
  ".ppt",
  ".odt",
  ".ods",
  ".odp",
  ".rtf",
  ".epub",
  ".fb2",
  ".fb2.zip",
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".html",
  ".htm",
  ".xml",
  ".log",
  ".srt",
  ".vtt",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".tif",
  ".tiff",
  ".cbz",
  ".cbr",
  ".zip",
].join(",");

export function outputExtension(filename: string, kind: Kind): string {
  const ext = extensionOf(filename);
  if (kind === "docx" && (ext === "docx" || ext === "docm")) return ext;
  if (kind === "xlsx" && (ext === "xlsx" || ext === "xlsm")) return ext;
  if (kind === "pptx" && (ext === "pptx" || ext === "pptm")) return ext;
  if (kind === "odf") return ext || "odt";
  if (kind === "xls" || kind === "legacy-doc" || kind === "legacy-ppt") return kind === "xls" ? "xlsx" : "docx";
  if (kind === "image" && (ext === "gif" || ext === "bmp" || ext === "tif" || ext === "tiff")) return "png";
  if (kind === "comic") return ext === "cbr" || ext === "zip" || ext === "cb7" ? "cbz" : "cbz";
  if (kind === "fb2") return "fb2";
  if (kind === "srt") return ext === "vtt" ? "vtt" : "srt";
  if (kind === "csv") return ext === "tsv" ? "tsv" : "csv";
  if (kind === "md") return "md";
  if (kind === "html") return ext === "htm" ? "htm" : "html";
  return ext || "txt";
}

export function mimeFor(ext: string): string {
  const map: Record<string, string> = {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    docm: "application/vnd.ms-word.document.macroEnabled.12",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
    odt: "application/vnd.oasis.opendocument.text",
    ods: "application/vnd.oasis.opendocument.spreadsheet",
    odp: "application/vnd.oasis.opendocument.presentation",
    epub: "application/epub+zip",
    fb2: "application/x-fictionbook+xml",
    rtf: "application/rtf",
    txt: "text/plain;charset=utf-8",
    md: "text/markdown;charset=utf-8",
    csv: "text/csv;charset=utf-8",
    tsv: "text/tab-separated-values;charset=utf-8",
    json: "application/json",
    html: "text/html;charset=utf-8",
    htm: "text/html;charset=utf-8",
    xml: "application/xml",
    srt: "application/x-subrip",
    vtt: "text/vtt;charset=utf-8",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    cbz: "application/vnd.comicbook+zip",
  };
  return map[ext] ?? "application/octet-stream";
}
