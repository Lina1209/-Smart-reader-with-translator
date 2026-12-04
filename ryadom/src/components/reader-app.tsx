import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Download, Library, ScanLine, Trash2 } from "lucide-react";
import { ACCEPT, kindLabel, kindNote } from "@/lib/engine/kinds";
import { retryScans, runBlock, StopError } from "@/lib/engine/blocks";
import { downloadBlob, exportBook } from "@/lib/engine/export-book";
import { blockStats, countUnits, isVisualKind, rooted, VIEW_LINES, type JobMeta } from "@/lib/engine/job";
import { isRtl, LANGUAGES, languageLabel, OCR_CHOICES } from "@/lib/engine/languages";
import { deleteJob, listJobs, loadJob, saveJob } from "@/lib/engine/memory-db";
import { openDocument } from "@/lib/engine/open-document";
import { blit, copyCanvas, ensureReaderFonts, paintPage } from "@/lib/engine/paint";
import { loadPdf, renderPdfCanvas } from "@/lib/engine/pdf-book";
import { drawBytes, sheetImage } from "@/lib/engine/pictures";

type Phase = "idle" | "reading" | "ready" | "translating" | "exporting";

function pagesOf(meta: JobMeta): number {
  if (isVisualKind(meta.kind)) return Math.max(1, meta.sheets.length);
  const lines = meta.sheets[0]?.lines.length ?? 0;
  return Math.max(1, Math.ceil(lines / VIEW_LINES));
}

function reasonText(reason: "done" | "block" | "quota" | "paused" | "error", keep: boolean): string {
  if (reason === "done") return "Книга переведена целиком. Скачайте файл — обложка, картинки и колонтитулы остаются на местах.";
  if (reason === "quota") return "Квота на этот заход кончилась. Готовые блоки сохранены и не стираются. Нажмите «Продолжить», когда можно снова.";
  if (reason === "paused") return "Остановлено. Уже переведённое сохранено.";
  if (reason === "error") return "Этот фрагмент не прошёл. Уже готовое сохранено — нажмите «Продолжить».";
  return keep ? "Блок сохранён, беру следующий…" : "Блок сохранён. Нажмите «Продолжить» — следующий добавится к предыдущим.";
}

export function ReaderApp() {
  const [source, setSource] = useState("auto");
  const [target, setTarget] = useState("ru");
  const [ocr, setOcr] = useState("auto");
  const [glossary, setGlossary] = useState("");
  const [fromPage, setFromPage] = useState(1);
  const [toPage, setToPage] = useState(500);
  const [keepGoing, setKeepGoing] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [meta, setMeta] = useState<JobMeta | null>(null);
  const [shelf, setShelf] = useState<JobMeta[]>([]);
  const [page, setPage] = useState(0);
  const [view, setView] = useState<"both" | "orig" | "tr">("both");
  const [drag, setDrag] = useState(false);
  const bytesRef = useRef<ArrayBuffer | null>(null);
  const metaRef = useRef<JobMeta | null>(null);
  const keepRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<File | null>(null);

  useEffect(() => {
    ensureReaderFonts().catch(() => undefined);
    listJobs().then(setShelf).catch(() => undefined);
  }, []);

  useEffect(() => {
    keepRef.current = keepGoing;
  }, [keepGoing]);

  useEffect(() => {
    setPage(0);
    if (!meta) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelector(".spread")?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [meta?.id]);

  const stats = meta ? countUnits(meta.sheets) : null;
  const blocks = meta ? blockStats(meta) : null;
  const pageCount = meta ? pagesOf(meta) : 1;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (event.key === "ArrowRight") setPage((current) => Math.min(pageCount - 1, current + 1));
      if (event.key === "ArrowLeft") setPage((current) => Math.max(0, current - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pageCount]);

  const publish = (next: JobMeta) => {
    metaRef.current = next;
    setMeta({ ...next, blocks: next.blocks.slice(), sheets: next.sheets });
  };

  const refreshShelf = () => {
    listJobs().then(setShelf).catch(() => undefined);
  };

  const takeFile = async (file: File) => {
    setError("");
    setPhase("reading");
    setStatus("Читаю книгу…");
    fileRef.current = file;
    try {
      const opened = await openDocument(
        file,
        { source, target, ocr, glossary, from: fromPage, to: toPage },
        setStatus,
      );
      bytesRef.current = opened.bytes;
      if (opened.resumed) {
        setGlossary(opened.meta.glossary);
        setStatus("Нашёлся сохранённый перевод. Можно продолжить с места остановки.");
      } else {
        await saveJob(opened.meta, opened.bytes);
        const scans = opened.meta.sheets.some((sheet) => sheet.ocr === "pending");
        setStatus(scans ? "Книга прочитана. Сканы распознаются в ближайшем блоке, страница остаётся картинкой." : "Книга прочитана. Перевод пойдёт блоками и будет сохраняться.");
      }
      publish(opened.meta);
      setPhase("ready");
      refreshShelf();
    } catch (caught) {
      setPhase(metaRef.current ? "ready" : "idle");
      setStatus("");
      setError(caught instanceof Error ? caught.message : "Не удалось открыть файл.");
    }
  };

  const resume = async (id: string) => {
    setError("");
    setPhase("reading");
    setStatus("Открываю сохранённые блоки…");
    try {
      const saved = await loadJob(id);
      if (!saved) throw new Error("Сохранённый файл не найден.");
      bytesRef.current = saved.bytes;
      setSource(saved.meta.source);
      setTarget(saved.meta.target);
      setOcr(saved.meta.ocr);
      setGlossary(saved.meta.glossary);
      publish(saved.meta);
      setPhase("ready");
      setStatus("Продолжайте с места остановки. Готовые блоки не стираются.");
    } catch (caught) {
      setPhase("idle");
      setError(caught instanceof Error ? caught.message : "Не удалось открыть сохранение.");
    }
  };

  const translate = async () => {
    const current = metaRef.current;
    const bytes = bytesRef.current;
    if (!current || !bytes || phase === "translating") return;
    current.glossary = glossary;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPhase("translating");
    setError("");
    try {
      let again = true;
      while (again && metaRef.current) {
        const reason = await runBlock(metaRef.current, {
          bytes,
          signal: ctrl.signal,
          onStatus: setStatus,
          persist: async () => {
            if (!metaRef.current) return;
            metaRef.current.updatedAt = Date.now();
            await saveJob(metaRef.current);
            publish(metaRef.current);
          },
        });
        if (metaRef.current) {
          metaRef.current.updatedAt = Date.now();
          await saveJob(metaRef.current);
          publish(metaRef.current);
        }
        setStatus(reasonText(reason, keepRef.current));
        again = reason === "block" && keepRef.current && !ctrl.signal.aborted;
        if (again) await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } catch (caught) {
      if (caught instanceof StopError) setStatus(reasonText(caught.reason === "paused" ? "paused" : caught.reason, false));
      else setError(caught instanceof Error ? caught.message : "Перевод остановился.");
      if (metaRef.current) await saveJob(metaRef.current).catch(() => undefined);
    } finally {
      abortRef.current = null;
      setPhase("ready");
      refreshShelf();
    }
  };

  const saveFile = async () => {
    const current = metaRef.current;
    const bytes = bytesRef.current;
    if (!current || !bytes) return;
    setPhase("exporting");
    setError("");
    try {
      const result = await exportBook(current, bytes, setStatus);
      downloadBlob(result.blob, result.filename);
      setStatus("Файл собран. Всё, что ещё не переведено, осталось на языке оригинала.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось собрать файл.");
    } finally {
      setPhase("ready");
    }
  };

  const busy = phase === "reading" || phase === "translating" || phase === "exporting";
  const doneAll = Boolean(stats && stats.total > 0 && stats.done >= stats.total && meta?.sheets.every((sheet) => sheet.ocr !== "pending"));

  const targets = useMemo(() => LANGUAGES.filter((lang) => lang.id !== "auto"), []);

  return (
    <div
      className={`desk ${drag ? "is-drag" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDrag(false);
        const file = event.dataTransfer.files?.[0];
        if (file && !busy) void takeFile(file);
      }}
    >
      <header className="mast">
        <div className="brand">
          <BookOpen aria-hidden="true" />
          <div>
            <p className="eyebrow">Читальня</p>
            <h1>Рядом</h1>
          </div>
        </div>
        <p className="lede">Оригинал и перевод в одном окне. Книга собирается блоками: оборвалась квота — следующий заход продолжается с того же места.</p>
      </header>

      <section className="controls">
        <label>
          Исходный
          <select value={source} onChange={(event) => setSource(event.target.value)} disabled={busy || Boolean(meta)}>
            {LANGUAGES.map((lang) => (
              <option key={lang.id} value={lang.id}>{lang.label}</option>
            ))}
          </select>
        </label>
        <label>
          Перевод
          <select value={target} onChange={(event) => setTarget(event.target.value)} disabled={busy || Boolean(meta)}>
            {targets.map((lang) => (
              <option key={lang.id} value={lang.id}>{lang.label}</option>
            ))}
          </select>
        </label>
        <label>
          Язык скана
          <select value={ocr} onChange={(event) => setOcr(event.target.value)} disabled={busy || Boolean(meta)}>
            {OCR_CHOICES.map((lang) => (
              <option key={lang.id} value={lang.id}>{lang.label}</option>
            ))}
          </select>
        </label>
        <label>
          Страницы PDF
          <span className="range">
            <input type="number" min={1} max={20000} value={fromPage} onChange={(event) => setFromPage(Number(event.target.value) || 1)} disabled={busy} aria-label="С страницы" />
            <span>—</span>
            <input type="number" min={1} max={20000} value={toPage} onChange={(event) => setToPage(Number(event.target.value) || 500)} disabled={busy} aria-label="По страницу" />
          </span>
        </label>
      </section>

      <details className="glossary">
        <summary>Глоссарий для следующих блоков</summary>
        <textarea
          value={glossary}
          onChange={(event) => setGlossary(event.target.value)}
          placeholder={"Имя = Name\nГород = City"}
          rows={3}
          disabled={phase === "translating"}
        />
        <p>Уже переведённые блоки не переписываются. Пары применятся только к новым фрагментам.</p>
      </details>

      {!meta && (
        <section className={`drop ${drag ? "is-drag" : ""}`}>
          <ScanLine aria-hidden="true" />
          <h2>Положите книгу</h2>
          <p>Word, Excel, RTF, PDF, EPUB, FB2, TXT, комиксы CBZ, JPG и PNG. До 500 страниц. Скан остаётся страницей: рисунок на месте, перевод ложится на строки.</p>
          <div className="row">
            <button type="button" className="press" onClick={() => inputRef.current?.click()} disabled={busy}>Открыть файл</button>
            <button type="button" className="quiet" onClick={() => void fetchSample("/samples/sample-en.pdf", "sample-en.pdf")} disabled={busy}>Пример PDF</button>
            <button type="button" className="quiet" onClick={() => void fetchSample("/samples/sample-en.txt", "sample-en.txt")} disabled={busy}>Пример текста</button>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void takeFile(file);
            }}
          />
        </section>
      )}

      {!meta && shelf.length > 0 && (
        <section className="shelf">
          <h2><Library aria-hidden="true" /> Сохранённые книги</h2>
          <ul>
            {shelf.slice(0, 8).map((job) => {
              const units = countUnits(job.sheets);
              return (
                <li key={job.id}>
                  <button type="button" onClick={() => void resume(job.id)}>
                    <strong>{job.filename}</strong>
                    <span>{languageLabel(job.target)} · {units.done} из {units.total || "—"} · {job.blocks.length} блок.</span>
                  </button>
                  <button type="button" className="icon" aria-label="Удалить сохранение" onClick={() => void forget(job.id)}>
                    <Trash2 aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {meta && stats && blocks && (
        <section className="work">
          <div className="fileline">
            <div>
              <h2>{meta.filename}</h2>
              <p>{kindLabel(meta.kind)} · {kindNote(meta.kind)}</p>
              {meta.kind === "pdf" && <p>В файле {meta.totalPages} стр. Сейчас открыты {meta.fromPage}–{meta.toPage}.</p>}
            </div>
            <button type="button" className="quiet" onClick={() => { metaRef.current = null; bytesRef.current = null; setMeta(null); setStatus(""); setPhase("idle"); }} disabled={busy}>К полке</button>
          </div>

          <div className="meter" aria-hidden="true"><span style={{ width: `${stats.total ? (stats.done / stats.total) * 100 : 0}%` }} /></div>
          <p className="progress">
            Блок {doneAll ? blocks.total : Math.min(blocks.total, blocks.finished + 1)} из {blocks.total}
            {" · "}
            {stats.done} из {stats.total} фрагментов
            {isVisualKind(meta.kind) ? ` · страницы ${stats.pagesDone} из ${stats.pages}` : ""}
          </p>
          <ol className="blocks">
            {meta.blocks.length === 0 && <li>Пока нет сохранённых блоков.</li>}
            {meta.blocks.slice(-6).map((block) => <li key={block.at}>{block.label}</li>)}
          </ol>

          <div className="row">
            {phase === "translating" ? (
              <button type="button" className="press" onClick={() => abortRef.current?.abort()}>Остановить</button>
            ) : (
              <button type="button" className="press" onClick={() => void translate()} disabled={busy || doneAll}>
                {stats.done > 0 ? "Продолжить" : "Перевести блок"}
              </button>
            )}
            <button type="button" className="quiet" onClick={() => void saveFile()} disabled={busy}>
              <Download aria-hidden="true" /> Скачать
            </button>
            {meta.sheets.some((sheet) => sheet.ocr === "failed") && (
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => {
                  if (!metaRef.current) return;
                  retryScans(metaRef.current);
                  publish(metaRef.current);
                  setStatus("Сканы снова в очереди. Нажмите «Продолжить».");
                }}
              >
                Повторить сканы
              </button>
            )}
            <label className="check">
              <input type="checkbox" checked={keepGoing} onChange={(event) => setKeepGoing(event.target.checked)} disabled={phase === "translating"} />
              Идти дальше, пока хватает квоты
            </label>
          </div>
          {fileRef.current && meta.kind === "pdf" && (
            <button type="button" className="linkish" disabled={busy} onClick={() => fileRef.current && void takeFile(fileRef.current)}>
              Открыть другой диапазон страниц с этими настройками
            </button>
          )}
        </section>
      )}

      {(status || error) && (
        <p className={error ? "banner bad" : "banner"} role={error ? "alert" : "status"}>{error || status}</p>
      )}

      {meta && bytesRef.current && (
        <section className="spread" data-view={view}>
          <div className="spread-bar">
            <button type="button" className="icon" onClick={() => setPage((current) => Math.max(0, current - 1))} disabled={page === 0} aria-label="Предыдущая страница">
              <ChevronLeft />
            </button>
            <span>Стр. {page + 1} из {pageCount}</span>
            <button type="button" className="icon" onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))} disabled={page >= pageCount - 1} aria-label="Следующая страница">
              <ChevronRight />
            </button>
            <div className="seg" role="tablist" aria-label="Какие страницы показать">
              {(["both", "orig", "tr"] as const).map((item) => (
                <button key={item} type="button" role="tab" aria-selected={view === item} className={view === item ? "on" : ""} onClick={() => setView(item)}>
                  {item === "both" ? "Оба" : item === "orig" ? "Оригинал" : "Перевод"}
                </button>
              ))}
            </div>
          </div>
          {isVisualKind(meta.kind) ? (
            <VisualSpread meta={meta} bytes={bytesRef.current} page={page} />
          ) : (
            <FlowSpread meta={meta} page={page} />
          )}
        </section>
      )}
    </div>
  );

  async function fetchSample(path: string, name: string) {
    const response = await fetch(rooted(path));
    if (!response.ok) {
      setError("Пример не открылся.");
      return;
    }
    const blob = await response.blob();
    await takeFile(new File([blob], name));
  }

  async function forget(id: string) {
    await deleteJob(id);
    if (metaRef.current?.id === id) {
      metaRef.current = null;
      bytesRef.current = null;
      setMeta(null);
      setPhase("idle");
    }
    refreshShelf();
  }
}

function VisualSpread({ meta, bytes, page }: { meta: JobMeta; bytes: ArrayBuffer; page: number }) {
  const leftRef = useRef<HTMLCanvasElement>(null);
  const rightRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, HTMLCanvasElement>());
  const sheet = meta.sheets[page];
  const sig = sheet?.lines.map((line) => line.translation ?? "").join("\u0001") ?? "";
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!sheet) return;
    let cancel = false;
    const pane = leftRef.current?.parentElement?.clientWidth ?? 420;
    const width = Math.max(280, Math.round((Math.min(pane, 720) * Math.min(window.devicePixelRatio || 1, 2)) / 20) * 20);
    const key = `${meta.fileKey}:${sheet.index}:${width}`;
    (async () => {
      setNote("");
      await ensureReaderFonts();
      try {
        let original = cache.current.get(key);
        if (!original) {
          original = meta.kind === "pdf"
            ? await renderPdfCanvas(await loadPdf(bytes, meta.fileKey), sheet.index, width)
            : await drawBytes(await sheetImage(bytes, meta.kind === "comic" ? "comic" : "image", meta.fileKey, sheet), width);
          cache.current.set(key, original);
          if (cache.current.size > 8) {
            const oldest = cache.current.keys().next().value;
            if (oldest) cache.current.delete(oldest);
          }
        }
        if (cancel || !leftRef.current || !rightRef.current) return;
        blit(leftRef.current, original);
        const translated = copyCanvas(original);
        const ctx = translated.getContext("2d");
        if (ctx) paintPage(ctx, sheet.lines, isRtl(meta.target));
        blit(rightRef.current, translated);
        if (sheet.ocr === "pending") setNote("Скан ждёт своего блока. Страница останется картинкой, текст ляжет на строки.");
        else if (sheet.ocr === "failed") setNote(sheet.error || "Скан не распознан. В файле эта страница останется как в оригинале.");
      } catch (caught) {
        if (!cancel) setNote(caught instanceof Error ? caught.message : "Страница не открылась");
      }
    })();
    return () => {
      cancel = true;
    };
  }, [sheet, sig, bytes, meta.fileKey, meta.kind, meta.target, page]);

  return (
    <>
      <figure className="pane pane-orig">
        <figcaption>Оригинал</figcaption>
        <canvas ref={leftRef} />
      </figure>
      <figure className="pane pane-tr">
        <figcaption>Перевод</figcaption>
        <canvas ref={rightRef} />
      </figure>
      {note && <p className="caption">{note}</p>}
    </>
  );
}

function FlowSpread({ meta, page }: { meta: JobMeta; page: number }) {
  const lines = meta.sheets[0]?.lines ?? [];
  const slice = lines.slice(page * VIEW_LINES, page * VIEW_LINES + VIEW_LINES);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const lock = useRef(false);
  const rtl = isRtl(meta.target);

  const sync = (from: HTMLElement, to: HTMLElement) => {
    if (lock.current) return;
    lock.current = true;
    const span = from.scrollHeight - from.clientHeight;
    const ratio = span > 0 ? from.scrollTop / span : 0;
    to.scrollTop = ratio * (to.scrollHeight - to.clientHeight);
    lock.current = false;
  };

  return (
    <>
      <article className="pane pane-orig" ref={leftRef} onScroll={(event) => rightRef.current && sync(event.currentTarget, rightRef.current)}>
        <h3>Оригинал</h3>
        {slice.map((line, index) => <p key={`${page}-${index}`}>{line.text || " "}</p>)}
        {slice.length === 0 && <p className="pending">В этом файле нет текстовых фрагментов.</p>}
      </article>
      <article className="pane pane-tr" dir={rtl ? "rtl" : "ltr"} ref={rightRef} onScroll={(event) => leftRef.current && sync(event.currentTarget, leftRef.current)}>
        <h3>Перевод</h3>
        {slice.map((line, index) => (
          <p key={`${page}-${index}`} className={line.translation ? "" : "pending"}>{line.translation ?? "Ещё не переведено"}</p>
        ))}
      </article>
      <p className="caption">В окне — сверка. Скачанный файл сохраняет стили, обложку, картинки, оглавление и колонтитулы оригинала.</p>
    </>
  );
}
