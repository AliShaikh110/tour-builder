// The video (or photos) a spin was made from, kept on this device if the creator wants, so the
// frames can be made again with other settings without choosing the file again.
//
// Kept in the browser's private file storage (the Origin Private File System), not on the
// server: originals are big, the server takes only small uploads, and nothing else needs them.
// The creator can delete them at any time; without one, reprocessing needs the file again.

const ROOT = "spin-originals";

export interface OriginalInfo {
  kind: "video" | "images";
  files: number;
  bytes: number;
  savedAt: number;
}

type Directory = FileSystemDirectoryHandle;

export function canKeepOriginals(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";
}

async function spinDirectory(spinId: string, create: boolean): Promise<Directory | null> {
  if (!canKeepOriginals()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const originals = await root.getDirectoryHandle(ROOT, { create });
    return await originals.getDirectoryHandle(spinId, { create });
  } catch {
    return null;
  }
}

async function writeFile(directory: Directory, name: string, data: Blob | string): Promise<void> {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await (handle as FileSystemFileHandle & { createWritable: () => Promise<FileSystemWritableFileStream> }).createWritable();
  await writable.write(data);
  await writable.close();
}

/** Tells open pages (the editor's panel) that what is kept for a spin changed. */
export const ORIGINAL_CHANGED = "spin-original-changed";

function announce(spinId: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(ORIGINAL_CHANGED, { detail: spinId }));
}

/** Entry names in a directory (the typings don't have the async iterator everywhere). */
async function entryNames(directory: Directory): Promise<string[]> {
  const names: string[] = [];
  for await (const name of (directory as Directory & { keys(): AsyncIterable<string> }).keys()) names.push(name);
  return names;
}

/**
 * Keeps these files for the spin, replacing any kept before. The new copy is written next to the
 * old one and takes over only when complete, so a failed save (or files read from the old copy,
 * as when reprocessing) never loses what was kept. Resolves false if they couldn't be kept.
 */
export async function saveOriginal(spinId: string, kind: OriginalInfo["kind"], files: File[]): Promise<boolean> {
  const directory = await spinDirectory(spinId, true);
  if (!directory) return false;
  const generation = Date.now().toString(36);
  const names = files.map((file, i) => `${generation}-${String(i).padStart(4, "0")}-${file.name.replace(/[^\w.-]+/g, "_")}`);
  try {
    // Ask the browser not to clear them when space runs low (it may still ask the person).
    await navigator.storage.persist?.().catch(() => false);
    for (const [i, file] of files.entries()) await writeFile(directory, names[i], file);
    const info: OriginalInfo & { names: string[]; types: string[]; lastModified: number[] } = {
      kind,
      files: files.length,
      bytes: files.reduce((sum, f) => sum + f.size, 0),
      savedAt: Date.now(),
      names,
      types: files.map((f) => f.type),
      lastModified: files.map((f) => f.lastModified),
    };
    // Written last (and committed whole when closed): until then the old index stays in force.
    await writeFile(directory, "index.json", JSON.stringify(info));
    // The files of the copy kept before.
    const current = new Set([...names, "index.json"]);
    for (const name of await entryNames(directory)) {
      if (!current.has(name)) await directory.removeEntry(name).catch(() => undefined);
    }
    announce(spinId);
    return true;
  } catch {
    for (const name of names) await directory.removeEntry(name).catch(() => undefined);
    return false;
  }
}

async function readIndex(directory: Directory) {
  const handle = await directory.getFileHandle("index.json");
  return JSON.parse(await (await handle.getFile()).text()) as OriginalInfo & { names: string[]; types: string[]; lastModified: number[] };
}

/** What is kept for the spin, or null. */
export async function originalInfo(spinId: string): Promise<OriginalInfo | null> {
  const directory = await spinDirectory(spinId, false);
  if (!directory) return null;
  try {
    const { kind, files, bytes, savedAt } = await readIndex(directory);
    return { kind, files, bytes, savedAt };
  } catch {
    return null;
  }
}

/** The kept files, as files again (original names and types), or null. */
export async function loadOriginal(spinId: string): Promise<{ kind: OriginalInfo["kind"]; files: File[] } | null> {
  const directory = await spinDirectory(spinId, false);
  if (!directory) return null;
  try {
    const index = await readIndex(directory);
    const files = await Promise.all(
      index.names.map(async (name, i) => {
        const file = await (await directory.getFileHandle(name)).getFile();
        return new File([file], name.replace(/^(?:[a-z0-9]{6,12}-)?\d{4}-/, ""), { type: index.types[i] || file.type, lastModified: index.lastModified[i] });
      }),
    );
    return { kind: index.kind, files };
  } catch {
    return null;
  }
}

export async function deleteOriginal(spinId: string): Promise<void> {
  if (!canKeepOriginals()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const originals = await root.getDirectoryHandle(ROOT);
    await originals.removeEntry(spinId, { recursive: true });
    announce(spinId);
  } catch {
    // Nothing kept.
  }
}
