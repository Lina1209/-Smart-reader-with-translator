import { extensionOf, needsTranslation, rewriteContainers, rewriteLooseText, toBlob, type StringTranslator } from "@/lib/engine/text-utils";
import { translateMarkup } from "@/lib/engine/markup";
import { mimeFor, outputExtension, type Kind } from "@/lib/engine/kinds";

const DOCX_PART = /^word\/(document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml$/i;
const PPT_PART = /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+|charts\/chart\d+)\.xml$/i;

async function loadZip(data: Uint8Array) {
  const { default: JSZip } = await import("jszip");
  return JSZip.loadAsync(data);
}

async function readXml(zip: Awaited<ReturnType<typeof loadZip>>, name: string): Promise<string | null> {
  const file = zip.file(name);
  if (!file || file.dir) return null;
  return file.async("string");
}

async function writeXml(zip: Awaited<ReturnType<typeof loadZip>>, name: string, xml: string) {
  zip.file(name, xml);
}

function assertOfficeOpen(zip: Awaited<ReturnType<typeof loadZip>>) {
  if (zip.file("encryption.xml") || zip.file("EncryptedPackage")) {
    throw new Error("Файл защищён паролем. Снимите защиту и загрузите снова.");
  }
}

async function translatePart(name: string, xml: string, translate: StringTranslator, kind: Kind): Promise<string> {
  if (kind === "docx" && DOCX_PART.test(name)) return rewriteContainers(xml, "w:p", "w:t", translate);
  if (kind === "docx" && /^word\/diagrams\/.+\.xml$/i.test(name)) {
    return xml.includes("<a:t") ? rewriteContainers(xml, "a:p", "a:t", translate) : rewriteLooseText(xml, translate);
  }
  if (kind === "pptx" && PPT_PART.test(name)) return rewriteContainers(xml, "a:p", "a:t", translate);
  if (kind === "pptx" && /^ppt\/diagrams\/.+\.xml$/i.test(name)) return rewriteLooseText(xml, translate);
  if (kind === "xlsx" && name === "xl/sharedStrings.xml") return rewriteContainers(xml, "si", "t", translate);
  if (kind === "xlsx" && /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) return rewriteContainers(xml, "is", "t", translate);
  if (kind === "xlsx" && /^xl\/comments\d*\.xml$/i.test(name)) return rewriteContainers(xml, "text", "t", translate);
  if (kind === "xlsx" && /^xl\/threadedComments\//i.test(name)) return rewriteLooseText(xml, translate);
  if (kind === "xlsx" && /^xl\/(drawings|charts)\/.+\.xml$/i.test(name)) return rewriteContainers(xml, "a:p", "a:t", translate);
  if (kind === "odf" && (name === "content.xml" || name === "styles.xml")) return rewriteLooseText(xml, translate);
  return xml;
}

export async function translateOfficeZip(data: Uint8Array, filename: string, kind: Kind, translate: StringTranslator): Promise<Blob> {
  const zip = await loadZip(data);
  assertOfficeOpen(zip);
  const names = Object.keys(zip.files);
  for (const name of names) {
    const xml = await readXml(zip, name);
    if (xml === null || !name.endsWith(".xml")) continue;
    const next = await translatePart(name, xml, translate, kind);
    if (next !== xml) await writeXml(zip, name, next);
  }
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const ext = outputExtension(filename, kind);
  return toBlob(bytes, mimeFor(ext));
}

export async function translateEpub(data: Uint8Array, translate: StringTranslator): Promise<Blob> {
  const zip = await loadZip(data);
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
  for (const name of names) {
    if (!/\.(xhtml|html|htm|ncx|svg)$/i.test(name)) continue;
    const file = zip.file(name);
    if (!file) continue;
    const xml = await file.async("string");
    const mode = name.endsWith(".html") || name.endsWith(".htm") ? "html" : "xml";
    const next = await translateMarkup(xml, translate, mode);
    if (next !== xml) zip.file(name, next);
  }
  const { default: JSZip } = await import("jszip");
  const out = new JSZip();
  const mime = zip.file("mimetype");
  if (mime) out.file("mimetype", await mime.async("uint8array"), { compression: "STORE" });
  for (const name of names) {
    if (name === "mimetype") continue;
    const file = zip.file(name);
    if (!file) continue;
    out.file(name, await file.async("uint8array"));
  }
  const bytes = await out.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return toBlob(bytes, mimeFor("epub"));
}

export async function buildSimpleDocx(paragraphs: string[]): Promise<Blob> {
  const { default: JSZip } = await import("jszip");
  const { encodeXml } = await import("@/lib/engine/text-utils");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.folder("_rels")?.file(
    ".rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  const body = paragraphs
    .map((paragraph) => `<w:p><w:r><w:t xml:space="preserve">${encodeXml(paragraph)}</w:t></w:r></w:p>`)
    .join("");
  zip.folder("word")?.file(
    "document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body>
</w:document>`,
  );
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return toBlob(bytes, mimeFor("docx"));
}

export async function translateSpreadsheet97(data: Uint8Array, translate: StringTranslator): Promise<Blob> {
  const XLSX = await import("xlsx");
  const book = XLSX.read(data, { type: "array" });
  const refs: { sheet: string; cell: string; text: string }[] = [];
  for (const sheetName of book.SheetNames) {
    const sheet = book.Sheets[sheetName];
    for (const key of Object.keys(sheet)) {
      if (key.startsWith("!")) continue;
      const cell = sheet[key] as { t?: string; v?: unknown; w?: string };
      if (cell?.t === "s" && typeof cell.v === "string" && needsTranslation(cell.v)) {
        refs.push({ sheet: sheetName, cell: key, text: cell.v });
      }
    }
  }
  const translated = refs.length ? await translate(refs.map((ref) => ref.text)) : [];
  refs.forEach((ref, index) => {
    const cell = book.Sheets[ref.sheet][ref.cell] as { t?: string; v?: unknown; w?: string };
    const next = translated[index] ?? ref.text;
    cell.v = next;
    cell.w = next;
  });
  const output = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  return toBlob(new Uint8Array(output), mimeFor("xlsx"));
}

export function keepExtension(filename: string, kind: Kind): string {
  return outputExtension(filename, kind);
}

export function officeExtension(filename: string): string {
  return extensionOf(filename);
}
