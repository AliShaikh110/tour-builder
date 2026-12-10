import { toast } from "sonner";
import { create } from "zustand";
import { api, ApiError, errorMessage, getToken, type Page } from "../api";
import type { OutputConfig } from "./processing/config";
import { ProcessingCancelled } from "./processing/media";
import type { Progress, RenderedFrame, RenderResult, SpinPlan } from "./processing/pipeline";
import { DEFAULT_SPIN_SETTINGS, type Spin, type SpinFrame, type SpinSettings, type SpinSource, type SpinSummary } from "./types";

// Product spins on the backend (/api/spins), the editor's store of open spins, and saving
// changes shortly after they are made (like the tours' autosave, but on its own).

type ApiSpin = Omit<Spin, "createdAt" | "updatedAt" | "revision" | "quality" | "storageBytes"> & {
  createdAt: string;
  updatedAt: string;
  // Not sent by servers from before these were added.
  revision?: number;
  quality?: number;
  storageBytes?: number | null;
};
type ApiSpinSummary = Omit<SpinSummary, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };

export function fromApi(spin: ApiSpin): Spin {
  return {
    ...spin,
    revision: spin.revision ?? 1,
    quality: spin.quality ?? 86,
    storageBytes: spin.storageBytes ?? null,
    settings: { ...DEFAULT_SPIN_SETTINGS, ...spin.settings, controls: { ...DEFAULT_SPIN_SETTINGS.controls, ...spin.settings?.controls } },
    createdAt: Date.parse(spin.createdAt),
    updatedAt: Date.parse(spin.updatedAt),
  };
}

/** What PUT /api/spins/:id takes. */
function toSaveBody(spin: Spin) {
  const { title, status, width, height, frames, settings, source } = spin;
  return { title, status, width, height, frames, settings, source };
}

export async function fetchSpins(page: number, limit: number): Promise<Page<SpinSummary>> {
  const result = await api<Page<ApiSpinSummary>>(`/spins?page=${page}&limit=${limit}`);
  return {
    ...result,
    items: result.items.map((s) => ({
      ...s,
      storageBytes: s.storageBytes ?? 0,
      createdAt: Date.parse(s.createdAt),
      updatedAt: Date.parse(s.updatedAt),
    })),
  };
}

export async function deleteSpin(spinId: string): Promise<void> {
  await api(`/spins/${spinId}`, { method: "DELETE" });
  useSpinStore.getState().remove(spinId);
  forgetSpinLoad(spinId);
  // The original kept on this device for reprocessing is of no use any more.
  void import("./originals").then((m) => m.deleteOriginal(spinId)).catch(() => undefined);
}

export interface SpinCapabilities {
  /** The storage makes smaller copies on delivery (ImageKit), so no previews are stored. */
  resizesOnDelivery: boolean;
  maxFrames: number;
  maxUploadBytes: number;
}

let capabilities: Promise<SpinCapabilities> | null = null;

/** What the server's storage can do; asked once per page visit. */
export function getSpinCapabilities(): Promise<SpinCapabilities> {
  capabilities ??= api<SpinCapabilities>("/spins/capabilities").catch((error) => {
    capabilities = null;
    throw error;
  });
  return capabilities;
}

export interface SpinMatch {
  id: string;
  title: string;
  status: Spin["status"];
  frameCount: number;
  configKey: string | null;
  updatedAt: number;
}

/** Your spins made from the same video or photos (and with configKey, the same settings). */
export async function findMatchingSpins(fingerprint: string, configKey?: string, signal?: AbortSignal): Promise<SpinMatch[]> {
  const query = new URLSearchParams({ fingerprint, ...(configKey ? { configKey } : {}) });
  const result = await api<{ items: (Omit<SpinMatch, "updatedAt"> & { updatedAt: string })[] }>(`/spins/matches?${query}`, { signal });
  return result.items.map((m) => ({ ...m, updatedAt: Date.parse(m.updatedAt) }));
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

interface SpinStore {
  spins: Record<string, Spin>;
  /** A spin as the server has it (not saved back). */
  receive: (spin: Spin) => void;
  update: (spinId: string, change: Partial<Spin> | ((spin: Spin) => Partial<Spin>)) => void;
  updateSettings: (spinId: string, change: Partial<SpinSettings>) => void;
  remove: (spinId: string) => void;
}

/** Spins that came from the server, so putting them in the store doesn't save them back. */
const serverCopies = new WeakSet<Spin>();

export const useSpinStore = create<SpinStore>()((set) => ({
  spins: {},
  receive: (spin) => {
    serverCopies.add(spin);
    set((state) => ({ spins: { ...state.spins, [spin.id]: spin } }));
  },
  update: (spinId, change) =>
    set((state) => {
      const spin = state.spins[spinId];
      if (!spin) return state;
      const patch = typeof change === "function" ? change(spin) : change;
      return { spins: { ...state.spins, [spinId]: { ...spin, ...patch, updatedAt: Date.now() } } };
    }),
  updateSettings: (spinId, change) =>
    set((state) => {
      const spin = state.spins[spinId];
      if (!spin) return state;
      return { spins: { ...state.spins, [spinId]: { ...spin, settings: { ...spin.settings, ...change }, updatedAt: Date.now() } } };
    }),
  remove: (spinId) =>
    set((state) => {
      const spins = { ...state.spins };
      delete spins[spinId];
      return { spins };
    }),
}));

export function useSpin(spinId: string): Spin | undefined {
  return useSpinStore((s) => s.spins[spinId]);
}

// ---------------------------------------------------------------------------
// Autosave
// ---------------------------------------------------------------------------

const SAVE_DELAY_MS = 700;
export type SaveStatus = "saving" | "saved" | "error";
export const useSpinSaveStatus = create<Record<string, SaveStatus>>()(() => ({}));
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const queues = new Map<string, Promise<void>>();

function enqueue<T>(spinId: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(spinId) ?? Promise.resolve()).then(task);
  queues.set(
    spinId,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function saveNow(spinId: string): Promise<void> {
  clearTimeout(timers.get(spinId));
  timers.delete(spinId);
  return enqueue(spinId, async () => {
    const spin = useSpinStore.getState().spins[spinId];
    if (!spin) return;
    try {
      await api(`/spins/${spinId}`, { method: "PUT", body: toSaveBody(spin) });
      if (!timers.has(spinId)) useSpinSaveStatus.setState({ [spinId]: "saved" });
    } catch (error) {
      useSpinSaveStatus.setState({ [spinId]: "error" });
      toast.error("Couldn't save your changes", {
        id: `save-spin-${spinId}`,
        description: errorMessage(error),
        action: { label: "Retry", onClick: () => void saveNow(spinId) },
      });
    }
  });
}

/** Sends a waiting save now; resolves when everything queued for the spin is done. */
export function flushSpinSave(spinId: string): Promise<void> {
  if (timers.has(spinId)) return saveNow(spinId);
  return queues.get(spinId) ?? Promise.resolve();
}

export function flushAllSpinSaves(): Promise<void> {
  const ids = new Set([...timers.keys(), ...queues.keys()]);
  return Promise.all([...ids].map(flushSpinSave)).then(() => undefined);
}

let autosaveStarted = false;

/** Starts saving edited spins. Safe to call more than once. */
export function startSpinAutosave(): void {
  if (autosaveStarted || typeof window === "undefined") return;
  autosaveStarted = true;
  useSpinStore.subscribe((state, previous) => {
    for (const [id, spin] of Object.entries(state.spins)) {
      if (spin === previous.spins[id] || serverCopies.has(spin)) continue;
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => void saveNow(id), SAVE_DELAY_MS));
      useSpinSaveStatus.setState({ [id]: "saving" });
    }
    for (const id of Object.keys(previous.spins)) {
      if (state.spins[id]) continue;
      clearTimeout(timers.get(id));
      timers.delete(id);
      useSpinSaveStatus.setState({ [id]: "saved" });
    }
  });
  window.addEventListener("beforeunload", (event) => {
    const unsaved = Object.values(useSpinSaveStatus.getState()).some((status) => status !== "saved");
    if (unsaved && getToken()) event.preventDefault();
  });
}

// ---------------------------------------------------------------------------
// Loading, once per page visit (components wait with React's use()).
// ---------------------------------------------------------------------------

export type SpinLoad = { ok: true; canEdit: boolean } | { ok: false; status: number; message: string };
const loads = new Map<string, Promise<SpinLoad>>();

function once(key: string, load: () => Promise<SpinLoad>): Promise<SpinLoad> {
  let promise = loads.get(key);
  if (!promise) {
    promise = load().catch(
      (error): SpinLoad => ({ ok: false, status: error instanceof ApiError ? error.status : 0, message: errorMessage(error) }),
    );
    loads.set(key, promise);
  }
  return promise;
}

/** One of your spins (any spin, for an admin), for the editor. */
export function loadSpin(spinId: string): Promise<SpinLoad> {
  return once(`edit:${spinId}`, async () => {
    useSpinStore.getState().receive(fromApi(await api<ApiSpin>(`/spins/${spinId}`)));
    return { ok: true, canEdit: true };
  });
}

/** For the visitor pages: your own spin (drafts too) when logged in, otherwise the published one. */
export function loadViewerSpin(spinId: string, signedIn: boolean): Promise<SpinLoad> {
  return once(`view:${spinId}:${signedIn}`, async () => {
    if (signedIn) {
      const own = await loadSpin(spinId);
      if (own.ok || own.status === 0) return own;
    }
    useSpinStore.getState().receive(fromApi(await api<ApiSpin>(`/public/spins/${spinId}`, { auth: false })));
    return { ok: true, canEdit: false };
  });
}

/**
 * Loads the spin again (its frames were replaced since the page opened: their old files are
 * gone). The viewer then carries on with the new frames.
 */
export async function refreshViewerSpin(spinId: string, canEdit: boolean): Promise<void> {
  const fresh = canEdit ? await api<ApiSpin>(`/spins/${spinId}`) : await api<ApiSpin>(`/public/spins/${spinId}`, { auth: false });
  useSpinStore.getState().receive(fromApi(fresh));
}

export function forgetSpinLoad(spinId: string): void {
  for (const key of [...loads.keys()]) if (key.includes(spinId)) loads.delete(key);
}

// ---------------------------------------------------------------------------
// Making a spin's frames: rendered in the browser and uploaded as they are made
// ---------------------------------------------------------------------------

async function uploadImage(spinId: string, blob: Blob, name: string, signal?: AbortSignal): Promise<{ id: string; url: string }> {
  const form = new FormData();
  form.append("file", blob, name);
  let lastError: unknown;
  // A dropped connection shouldn't cost the whole upload: try each image up to three times.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await api<{ id: string; url: string }>(`/spins/${spinId}/media`, { method: "POST", form, signal });
    } catch (error) {
      lastError = error;
      if (signal?.aborted) break;
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) break;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** Uploads waiting at most: rendering pauses beyond this, so finished frames don't pile up in memory. */
const UPLOAD_BACKLOG = 12;
const UPLOAD_CONCURRENCY = 4;

export interface FrameUpload {
  /** Queues one frame's images; waits while too many are waiting. Throws if an upload failed. */
  add: (index: number, frame: RenderedFrame) => Promise<void>;
  /** Waits for every upload: the frames in viewing order, and each file's address. */
  finish: () => Promise<{ frames: SpinFrame[]; media: Record<string, string>; bytes: number }>;
  /** Stops, and deletes every image uploaded so far (a cancelled or failed run leaves nothing behind). */
  discard: () => Promise<void>;
}

/** Uploads frames for a spin, a few at a time, as they are made. */
export function startFrameUpload(spinId: string, onUploaded?: (done: number, bytes: number) => void): FrameUpload {
  const controller = new AbortController();
  const frames: SpinFrame[] = [];
  const media: Record<string, string> = {};
  const uploadedIds: string[] = [];
  const waiting: (() => Promise<void>)[] = [];
  let running = 0;
  let done = 0;
  let bytes = 0;
  let failure: unknown = null;
  let wakeAdders: (() => void)[] = [];
  let wakeFinish: (() => void) | null = null;
  const extension = (blob: Blob) => (blob.type === "image/webp" ? "webp" : "jpg");

  const settle = () => {
    for (const wake of wakeAdders) wake();
    wakeAdders = [];
    if (!running && !waiting.length) wakeFinish?.();
  };
  const pump = () => {
    while (!failure && running < UPLOAD_CONCURRENCY && waiting.length) {
      const task = waiting.shift()!;
      running++;
      task()
        .catch((error) => {
          failure ??= error;
          controller.abort(new ProcessingCancelled());
        })
        .finally(() => {
          running--;
          pump();
          settle();
        });
    }
  };

  return {
    async add(index, frame) {
      if (failure) throw failure;
      waiting.push(async () => {
        const name = `frame-${index + 1}`;
        const [full, thumb] = await Promise.all([
          uploadImage(spinId, frame.full, `${name}.${extension(frame.full)}`, controller.signal),
          frame.thumb ? uploadImage(spinId, frame.thumb, `${name}-preview.${extension(frame.thumb)}`, controller.signal) : null,
        ]);
        media[full.id] = full.url;
        uploadedIds.push(full.id);
        if (thumb) {
          media[thumb.id] = thumb.url;
          uploadedIds.push(thumb.id);
        }
        frames[index] = {
          id: crypto.randomUUID(),
          mediaKey: full.id,
          ...(thumb ? { thumbKey: thumb.id } : {}),
          ...(frame.blurry ? { blurry: true } : {}),
        };
        bytes += frame.full.size + (frame.thumb?.size ?? 0);
        onUploaded?.(++done, bytes);
      });
      pump();
      while (!failure && waiting.length + running > UPLOAD_BACKLOG) {
        await new Promise<void>((resolve) => wakeAdders.push(resolve));
      }
      if (failure) throw failure;
    },
    async finish() {
      while (running || waiting.length) {
        if (failure) break;
        await new Promise<void>((resolve) => {
          wakeFinish = resolve;
        });
      }
      if (failure) throw failure;
      return { frames: frames.filter(Boolean), media, bytes };
    },
    async discard() {
      failure ??= new ProcessingCancelled();
      controller.abort(new ProcessingCancelled());
      waiting.length = 0;
      // Wait for requests in flight to end, so none finishes after the clean-up.
      while (running) await new Promise<void>((resolve) => wakeAdders.push(resolve));
      await Promise.all(
        uploadedIds.map((id) => api(`/spins/${spinId}/media/${id}`, { method: "DELETE" }).catch(() => undefined)),
      );
    },
  };
}

/** Settings that suit the frames: the viewer's background matches their backdrop. */
function settingsFor(source: SpinSource, base: SpinSettings = DEFAULT_SPIN_SETTINGS): SpinSettings {
  const background = source.backgroundColor ?? base.background;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16));
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 140;
  return { ...base, background, theme: light ? "light" : "dark", startFrameId: null };
}

export type SpinTarget = { kind: "create"; title: string } | { kind: "replace"; spinId: string };

export interface MakeFramesProgress extends Progress {
  /** Frames uploaded, and their bytes. */
  uploaded: number;
  uploadedBytes: number;
  total: number;
}

/**
 * Makes the frames with these settings and uploads each as soon as it is made. A new spin is
 * created first (so frames have somewhere to go); replacing keeps the spin's current frames
 * until the new ones are all uploaded and saved. Cancelled or failed, everything uploaded is
 * deleted again (and a new spin with it), so nothing is left behind.
 */
export async function makeSpinFrames(
  target: SpinTarget,
  plan: SpinPlan,
  config: OutputConfig,
  { signal, onProgress }: { signal: AbortSignal; onProgress?: (progress: MakeFramesProgress) => void },
): Promise<{ spin: Spin; result: RenderResult }> {
  const { resizesOnDelivery } = await getSpinCapabilities();
  if (target.kind === "replace") await flushSpinSave(target.spinId);
  const spinId = target.kind === "create" ? (await api<ApiSpin>("/spins", { method: "POST", body: { title: target.title } })).id : target.spinId;

  let total = Math.min(config.frameCount, plan.distinctFrames);
  let rendered: Progress = { stage: "render", fraction: 0 };
  let uploaded = 0;
  let uploadedBytes = 0;
  const report = () => onProgress?.({ ...rendered, preview: undefined, uploaded, uploadedBytes, total });
  const upload = startFrameUpload(spinId, (done, bytes) => {
    uploaded = done;
    uploadedBytes = bytes;
    report();
  });
  try {
    const result = await plan.render(config, {
      signal,
      previews: !resizesOnDelivery,
      onFrame: (index, frame) => upload.add(index, frame),
      onProgress: (progress) => {
        rendered = progress;
        onProgress?.({ ...progress, uploaded, uploadedBytes, total });
      },
    });
    total = result.frameCount;
    const { frames, bytes } = await upload.finish();
    if (signal.aborted) throw new ProcessingCancelled();
    const source: SpinSource = { ...result.report, outputBytes: bytes };

    let body;
    if (target.kind === "create") {
      body = {
        title: target.title,
        status: "draft",
        width: result.width,
        height: result.height,
        frames,
        settings: settingsFor(source),
        source,
      };
    } else {
      const current = useSpinStore.getState().spins[spinId];
      if (!current) throw new Error("The spin isn't open any more.");
      body = {
        ...toSaveBody(current),
        width: result.width,
        height: result.height,
        frames,
        source,
        settings: { ...current.settings, startFrameId: null, background: source.backgroundColor ?? current.settings.background },
      };
    }
    // Saved directly (not by the autosave), so a failure here keeps the spin as it was.
    const saved = fromApi(await api<ApiSpin>(`/spins/${spinId}`, { method: "PUT", body }));
    useSpinStore.getState().receive(saved);
    loads.set(`edit:${saved.id}`, Promise.resolve({ ok: true, canEdit: true }));
    return { spin: saved, result };
  } catch (error) {
    await upload.discard();
    if (target.kind === "create") await api(`/spins/${spinId}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}
