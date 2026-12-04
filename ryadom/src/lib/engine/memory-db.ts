import type { JobMeta } from "@/lib/engine/job";

const DB = "ryadom-blocks";
const VERSION = 1;

type FileRow = { id: string; bytes: ArrayBuffer };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("jobs")) db.createObjectStore("jobs", { keyPath: "id" });
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Не удалось открыть память перевода"));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Ошибка памяти перевода"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Ошибка памяти перевода"));
    tx.onabort = () => reject(tx.error ?? new Error("Запись перевода прервана"));
  });
}

export function memoryAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

export async function saveJob(meta: JobMeta, bytes?: ArrayBuffer): Promise<void> {
  if (!memoryAvailable()) return;
  const db = await openDb();
  const tx = db.transaction(bytes ? ["jobs", "files"] : ["jobs"], "readwrite");
  tx.objectStore("jobs").put(meta);
  if (bytes) tx.objectStore("files").put({ id: meta.fileKey, bytes } satisfies FileRow);
  await transactionDone(tx);
  db.close();
}

export async function loadJob(id: string): Promise<{ meta: JobMeta; bytes: ArrayBuffer } | null> {
  if (!memoryAvailable()) return null;
  const db = await openDb();
  const meta = await requestToPromise(db.transaction("jobs").objectStore("jobs").get(id) as IDBRequest<JobMeta | undefined>);
  if (!meta) {
    db.close();
    return null;
  }
  const file = await requestToPromise(
    db.transaction("files").objectStore("files").get(meta.fileKey) as IDBRequest<FileRow | undefined>,
  );
  db.close();
  if (!file?.bytes) return null;
  return { meta, bytes: file.bytes };
}

export async function listJobs(): Promise<JobMeta[]> {
  if (!memoryAvailable()) return [];
  const db = await openDb();
  const rows = await requestToPromise(db.transaction("jobs").objectStore("jobs").getAll() as IDBRequest<JobMeta[]>);
  db.close();
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteJob(id: string): Promise<void> {
  if (!memoryAvailable()) return;
  const db = await openDb();
  const jobs = db.transaction("jobs", "readonly").objectStore("jobs");
  const all = await requestToPromise(jobs.getAll() as IDBRequest<JobMeta[]>);
  const target = all.find((job) => job.id === id);
  const tx = db.transaction(["jobs", "files"], "readwrite");
  tx.objectStore("jobs").delete(id);
  if (target && !all.some((job) => job.id !== id && job.fileKey === target.fileKey)) {
    tx.objectStore("files").delete(target.fileKey);
  }
  await transactionDone(tx);
  db.close();
}
