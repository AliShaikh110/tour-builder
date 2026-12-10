import { ladderWidth, networkInfo, resizesOnDelivery, variantUrl } from "./delivery";

// Loading a spin's frames for the viewer, so that a spin of up to 360 frames is never all
// downloaded, nor all decoded, for a visitor who doesn't need it.
//
// Downloading happens in stages that add up (1 → 36 → 120 → all, fewer stages for fewer frames):
//   - the frame on screen first (a small copy, then one the size it is shown);
//   - then frames spread evenly round the turn, so the first drag already turns all the way
//     round: only once the viewer is on screen, and without interaction only while that is not
//     every frame (or when the spin turns by itself);
//   - the rest once the visitor turns it: frames near the one on screen and ahead in the
//     direction of turning first, then the next stage spread round the turn.
// A frame from an earlier stage is never downloaded again, and the viewer always draws the
// nearest frame it has, so every stage only makes the turn smoother: never a jump or a blank.
//
// Requests go through one pool for the whole page, a few at a time, with viewers the visitor
// is turning first, then the visible ones; nothing loads in a hidden tab.
//
// Decoded frames (what drawing needs: width × height × 4 bytes each) are kept within a memory
// budget set by the device: those near the frame on screen and ahead of it are kept; the
// least useful go first. Downloaded files (much smaller) are kept apart from them, so a frame
// dropped from memory is decoded again without downloading it again.

export interface LoaderFrame {
  /** The frame's stored file (on ImageKit, resized on delivery). */
  full: string;
  /** A stored small preview (storage that can't resize on delivery), or null. */
  thumb: string | null;
}

export interface LoaderStats {
  frames: number;
  /** Frames each stage adds up to, and how far loading has gone. */
  stages: number[];
  stage: number;
  requests: number;
  failedRequests: number;
  /** Bytes of the files downloaded (or taken from the browser's cache). */
  bytes: number;
  /** Frames with a file downloaded. */
  framesLoaded: number;
  decodedFrames: number;
  decodedBytes: number;
  budgetBytes: number;
  inFlight: number;
  /** Width asked of the CDN for frames (null: the stored file). */
  variantWidth: number | null;
  interacted: boolean;
  visible: boolean;
}

const MAX_REQUESTS = 6;
const MAX_REQUESTS_PER_VIEWER = 4;
const MAX_DECODES = 2;
const STAGE_SIZES = [1, 36, 120];
/** A small copy of the frame on screen, shown first while its full-size one loads. */
const QUICK_WIDTH = 320;
/** Frames kept decoded near the one on screen: ahead in the turning direction, and behind it. */
const WINDOW_AHEAD = 8;
const WINDOW_BEHIND = 4;
/** Offscreen (or in a hidden tab) this long: decoded frames other than the one on screen are freed. */
const TRIM_AFTER_MS = 8000;
const MiB = 1024 * 1024;

const mod = (value: number, n: number) => ((value % n) + n) % n;

/** Frames spread evenly round the turn, starting at `start`. */
export function evenlySpread(n: number, count: number, start: number): number[] {
  const out = new Set<number>();
  for (let j = 0; j < count; j++) out.add(mod(start + Math.round((j * n) / count), n));
  return [...out];
}

/** How many frames each stage adds up to, for a spin of `n` frames: 1, 36, 120 (those below n), then n. */
export function stageSizes(n: number): number[] {
  if (n <= 1) return [n];
  return [...STAGE_SIZES.filter((s) => s < n), n];
}

/** Bytes of decoded frames a device can spare for one page's spins. */
export function decodedBudget(): number {
  const memory = (globalThis.navigator as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory;
  const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const gigabytes = memory ?? (coarse ? 3 : 8);
  return Math.max(48 * MiB, Math.min(256 * MiB, gigabytes * 32 * MiB));
}

// ---------------------------------------------------------------------------
// The page-wide request pool
// ---------------------------------------------------------------------------

const loaders = new Set<FrameLoader>();
let active = 0;
let scheduled = false;

function kick(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    runPool();
  });
}

function runPool(): void {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  while (active < MAX_REQUESTS) {
    const ready = [...loaders]
      .filter((l) => l.running < MAX_REQUESTS_PER_VIEWER)
      .map((l) => ({ loader: l, priority: l.priority() }))
      .filter((c) => c.priority > 0)
      .sort((a, b) => b.priority - a.priority);
    let started = false;
    for (const { loader } of ready) {
      const job = loader.take();
      if (!job) continue;
      active++;
      loader.running++;
      job().finally(() => {
        active--;
        loader.running--;
        kick();
      });
      started = true;
      break;
    }
    if (!started) return;
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    for (const loader of loaders) loader.pageShown(document.visibilityState !== "hidden");
    kick();
  });
}

/** Each loader's share of the decoded-frame budget: visible viewers get more. */
function shareOf(loader: FrameLoader): number {
  const total = decodedBudget();
  let weights = 0;
  for (const l of loaders) weights += l.weight();
  return Math.max(24 * MiB, (total * loader.weight()) / Math.max(1, weights));
}

if (typeof window !== "undefined") {
  // For measuring (tests, the browser console): what each spin on the page has loaded.
  (window as Window & { __spinViewerStats?: () => LoaderStats[] }).__spinViewerStats = () => [...loaders].map((l) => l.stats());
}

// ---------------------------------------------------------------------------
// One viewer's frames
// ---------------------------------------------------------------------------

class MissingFile extends Error {}

interface Download {
  /** Which frame (its stored file), so a decoded copy is found again after reordering. */
  key: string;
  blob: Blob | null;
  bytes: number;
  /** Width the file has: a CDN copy's width, the preview's, or the stored frame's. */
  width: number;
}

interface Decoded {
  key: string;
  url: string;
  image: ImageBitmap;
  width: number;
  bytes: number;
  used: number;
}

export interface FrameLoaderOptions {
  frames: LoaderFrame[];
  /** The stored frames' size. */
  width: number;
  height: number;
  /** WebP quality of the stored frames (CDN copies use the same). */
  quality: number;
  startIndex: number;
  /** The spin turns by itself: the first stage loads as soon as it is on screen. */
  autoplay: boolean;
  /** A frame became drawable. */
  onReady: () => void;
  /** A frame's file is gone (the spin was changed since it was opened). */
  onMissing?: () => void;
}

export class FrameLoader {
  running = 0;
  private frames: LoaderFrame[] = [];
  private keyIndex = new Map<string, number>();
  private width: number;
  private height: number;
  private quality: number;
  private start = 0;
  private autoplay: boolean;
  private onReady: () => void;
  private onMissing?: () => void;
  private cdn = false;

  private position = 0;
  private direction: 1 | -1 = 1;
  private visible = false;
  private pageVisible = typeof document === "undefined" || document.visibilityState !== "hidden";
  private interacted = false;
  private intent = false;
  private zoom = 1;
  /** Pixels wide the frame is drawn at (CSS width × device pixel ratio). */
  private needed = 0;
  /** Width asked of the CDN (null: the stored file); only ever grows, so files aren't fetched twice. */
  private variant: number | null | undefined = undefined;
  private stages: number[][] = [];
  private sizes: number[] = [];

  private downloads = new Map<string, Download>();
  /** Frame (stored file) → its downloaded files' addresses, and its decoded copies. */
  private downloadsOf = new Map<string, Set<string>>();
  private decodedOf = new Map<string, Set<Decoded>>();
  /** Address → the frame (stored file) it is a copy of. */
  private urlKeys = new Map<string, string>();
  /** The widest the frame has been shown (local storage: preview or full file; it never goes back). */
  private neededMax = 0;
  private inFlight = new Map<string, AbortController>();
  private failures = new Map<string, { count: number; until: number }>();
  private decoded = new Map<string, Decoded>();
  private decodedBytes = 0;
  private decoding = new Set<string>();
  private drawn: string | null = null;
  private trimTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private missingReported = false;
  private useImages = false;
  private networkErrors = 0;
  private counters = { requests: 0, failed: 0, bytes: 0 };

  constructor(options: FrameLoaderOptions) {
    this.width = options.width;
    this.height = options.height;
    this.quality = options.quality;
    this.autoplay = options.autoplay;
    this.onReady = options.onReady;
    this.onMissing = options.onMissing;
    this.setFrames(options.frames, options.startIndex, options.autoplay);
    loaders.add(this);
  }

  // ---------------------------------------------------------------------------
  // What the viewer tells it
  // ---------------------------------------------------------------------------

  setFrames(frames: LoaderFrame[], startIndex: number, autoplay: boolean): void {
    this.frames = frames;
    this.autoplay = autoplay;
    this.keyIndex = new Map(frames.map((f, i) => [f.full, i]));
    this.cdn = frames.length > 0 && resizesOnDelivery(frames[0].full);
    const n = frames.length;
    this.start = n ? mod(startIndex, n) : 0;
    this.position = this.start;
    this.sizes = stageSizes(n);
    this.stages = this.sizes.map((size) => evenlySpread(n, size, this.start));
    // Files of frames no longer in the spin aren't wanted any more.
    for (const [url, controller] of this.inFlight) {
      if (!this.keyIndex.has(this.keyOfUrl(url) ?? "")) controller.abort();
    }
    kick();
  }

  setSize(width: number, height: number, quality: number): void {
    this.width = width;
    this.height = height;
    this.quality = quality;
  }

  /** The frame on screen, and which way the turn is going. */
  setPosition(index: number, direction: 1 | -1): void {
    if (index === this.position && direction === this.direction) return;
    this.position = index;
    this.direction = direction;
    kick();
    this.pumpDecodes();
  }

  /** The frame is drawn `pixels` wide (CSS pixels × device pixel ratio). */
  setDisplayWidth(pixels: number): void {
    const { saveData, slow } = networkInfo();
    // Slow or data-saving connections get sharp-enough frames rather than the sharpest.
    this.needed = Math.round(saveData || slow ? pixels * 0.66 : pixels);
    const grew = this.needed > this.neededMax;
    this.neededMax = Math.max(this.neededMax, this.needed);
    if (grew && !this.cdn && this.variant !== undefined) {
      kick();
      this.pumpDecodes();
    }
    const next = this.cdn ? ladderWidth(this.needed, this.width) : null;
    if (this.variant === undefined || (this.variant !== null && (next === null || next > this.variant))) {
      this.variant = next;
      kick();
      this.pumpDecodes();
    }
  }

  setZoom(zoom: number): void {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    if (zoom > 1) this.interacted = true;
    kick();
    this.pumpDecodes();
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.scheduleTrim();
    if (visible) this.pumpDecodes();
    kick();
  }

  pageShown(visible: boolean): void {
    this.pageVisible = visible;
    this.scheduleTrim();
    if (visible) this.pumpDecodes();
  }

  /** The visitor turned, zoomed or pressed play: everything may load now. */
  interact(): void {
    if (this.interacted) return;
    this.interacted = true;
    kick();
  }

  /** The visitor is about to (pointer over it, keyboard focus): the first stage may load. */
  showIntent(): void {
    if (this.intent) return;
    this.intent = true;
    kick();
  }

  destroy(): void {
    this.destroyed = true;
    loaders.delete(this);
    if (this.trimTimer) clearTimeout(this.trimTimer);
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
    for (const entry of this.decoded.values()) entry.image.close();
    this.decoded.clear();
    this.decodedOf.clear();
    this.downloads.clear();
    this.downloadsOf.clear();
    this.decodedBytes = 0;
    kick();
  }

  // ---------------------------------------------------------------------------
  // What the viewer asks
  // ---------------------------------------------------------------------------

  /**
   * The best decoded image for frame `index`, or for the nearest frame that has one (looking
   * ahead in the turning direction first). null until anything is decoded.
   */
  frameFor(index: number): { image: ImageBitmap; exact: boolean } | null {
    const n = this.frames.length;
    if (!n) return null;
    const now = performance.now();
    for (let k = 0; k < n; k++) {
      const candidates = k ? [mod(index + k * this.direction, n), mod(index - k * this.direction, n)] : [index];
      for (const j of candidates) {
        const best = this.bestDecoded(j);
        if (best) {
          best.used = now;
          if (this.drawn !== best.url) {
            this.drawn = best.url;
            // What was on screen before may go now.
            this.trim();
          }
          return { image: best.image, exact: k === 0 };
        }
      }
    }
    return null;
  }

  /** Frames of the stages wanted so far that have a file, and how many that is. */
  progress(): { loaded: number; total: number; failed: boolean } {
    const wanted = this.wantedFrames();
    let loaded = 0;
    for (const i of wanted) if (this.hasDownload(i)) loaded++;
    // Nothing could be loaded: the frame on screen failed for good, and nothing else came.
    const failed =
      this.frames.length > 0 && this.variant !== undefined && this.downloads.size === 0 && (this.failures.get(this.baseUrl(this.position))?.count ?? 0) >= 3;
    return { loaded, total: wanted.size, failed };
  }

  stats(): LoaderStats {
    let framesLoaded = 0;
    for (let i = 0; i < this.frames.length; i++) if (this.hasDownload(i)) framesLoaded++;
    return {
      frames: this.frames.length,
      stages: this.sizes,
      stage: this.level(),
      requests: this.counters.requests,
      failedRequests: this.counters.failed,
      bytes: this.counters.bytes,
      framesLoaded,
      decodedFrames: this.decoded.size,
      decodedBytes: this.decodedBytes,
      budgetBytes: Math.round(shareOf(this)),
      inFlight: this.inFlight.size,
      variantWidth: this.variant ?? null,
      interacted: this.interacted,
      visible: this.visible,
    };
  }

  // ---------------------------------------------------------------------------
  // Addresses
  // ---------------------------------------------------------------------------

  private keyOfUrl(url: string): string | undefined {
    return this.urlKeys.get(url);
  }

  private addDownload(url: string, download: Download): void {
    this.downloads.set(url, download);
    let set = this.downloadsOf.get(download.key);
    if (!set) this.downloadsOf.set(download.key, (set = new Set()));
    set.add(url);
  }

  private removeDownload(url: string): void {
    const download = this.downloads.get(url);
    if (!download) return;
    this.downloads.delete(url);
    this.downloadsOf.get(download.key)?.delete(url);
  }

  private addDecoded(entry: Decoded): void {
    this.decoded.set(entry.url, entry);
    let set = this.decodedOf.get(entry.key);
    if (!set) this.decodedOf.set(entry.key, (set = new Set()));
    set.add(entry);
    this.decodedBytes += entry.bytes;
  }

  private removeDecoded(entry: Decoded, close = true): void {
    if (this.decoded.get(entry.url) === entry) this.decoded.delete(entry.url);
    this.decodedOf.get(entry.key)?.delete(entry);
    this.decodedBytes -= entry.bytes;
    if (close) entry.image.close();
  }

  private remember(url: string, key: string): string {
    this.urlKeys.set(url, key);
    return url;
  }

  private thumbWidth(): number {
    return this.width >= this.height ? Math.min(this.width, 480) : Math.round((Math.min(this.height, 480) * this.width) / this.height);
  }

  /** The file to show frame `i` at its displayed size. */
  private baseUrl(i: number): string {
    const frame = this.frames[i];
    if (this.cdn) return this.remember(variantUrl(frame.full, this.variant ?? null, this.quality), frame.full);
    const thumbEnough = frame.thumb && this.neededMax > 0 && this.neededMax <= this.thumbWidth() * 1.15;
    return this.remember(thumbEnough ? frame.thumb! : frame.full, frame.full);
  }

  /** A small file for frame `i`, to show something quickly; null when the base file is small already. */
  private quickUrl(i: number): string | null {
    const frame = this.frames[i];
    if (this.cdn) {
      if (this.variant !== null && (this.variant ?? 0) <= QUICK_WIDTH * 1.5) return null;
      return this.remember(variantUrl(frame.full, QUICK_WIDTH, this.quality), frame.full);
    }
    const base = this.baseUrl(i);
    return frame.thumb && base !== frame.thumb ? this.remember(frame.thumb, frame.full) : null;
  }

  /** The file for frame `i` when zoomed in: sharp at the zoomed size, up to the stored file. */
  private zoomUrl(i: number): string | null {
    if (this.zoom <= 1) return null;
    const frame = this.frames[i];
    if (!this.cdn) return this.remember(frame.full, frame.full);
    const width = ladderWidth(this.needed * this.zoom, this.width);
    return this.remember(variantUrl(frame.full, width, this.quality), frame.full);
  }

  /** The width the file at `url` has. */
  private widthOf(url: string, frame: LoaderFrame): number {
    if (url === frame.thumb) return this.thumbWidth();
    const match = /\/tr:w-(\d+)/.exec(url);
    return match ? Math.min(Number(match[1]), this.width) : this.width;
  }

  // ---------------------------------------------------------------------------
  // What to download, in order
  // ---------------------------------------------------------------------------

  /** How far through the stages loading may go now. */
  private level(): number {
    const last = this.sizes.length - 1;
    if (this.interacted) return last;
    if (!this.visible || !this.pageVisible) return 0;
    // Without interaction: the first spread of frames, but never every frame unless it turns by itself.
    const first = Math.min(1, last);
    if (this.autoplay) return first;
    const { saveData, slow } = networkInfo();
    const allowed = this.intent || (!saveData && !slow && this.downloads.size > 0);
    if (!allowed) return 0;
    return first === last && !this.intent ? 0 : first;
  }

  /** The frame loading centres on: the one on screen after an interaction, the start frame before. */
  private focus(): number {
    return this.interacted ? this.position : this.start;
  }

  private wantedFrames(): Set<number> {
    const set = new Set<number>([this.focus()]);
    const level = this.level();
    for (let s = 0; s <= level && s < this.stages.length; s++) for (const i of this.stages[s]) set.add(i);
    return set;
  }

  /** Circular distance, counting frames behind the turning direction as further away. */
  private distance(i: number): number {
    const n = this.frames.length;
    const ahead = this.direction > 0 ? mod(i - this.position, n) : mod(this.position - i, n);
    return Math.min(ahead, (n - ahead) * 1.6);
  }

  private hasDownload(i: number): boolean {
    const frame = this.frames[i];
    return Boolean(frame && this.downloadsOf.get(frame.full)?.size);
  }

  /** Every file wanted now, most important first. */
  private *wanted(): Generator<string> {
    const n = this.frames.length;
    if (!n || this.variant === undefined) return;
    // The frame on screen comes first once the visitor turns it. Turning by itself it doesn't: the
    // spread of the first stage stands in, so a visitor who only watches never loads every frame.
    const current = this.focus();
    // A quick small copy first, only before anything is on screen (later the nearest frame stands in).
    if (this.downloads.size === 0) {
      const quick = this.quickUrl(current);
      if (quick) yield quick;
    }
    yield this.baseUrl(current);
    const zoomed = this.zoomUrl(current);
    if (zoomed) yield zoomed;
    const level = this.level();
    for (let s = 1; s <= level; s++) {
      const members = [...this.stages[s]].sort((a, b) => this.distance(a) - this.distance(b));
      for (const i of members) yield this.baseUrl(i);
      if (s === 1 && this.interacted) {
        // Where the visitor is turning: the next frames ahead, then just behind.
        for (let k = 1; k <= WINDOW_AHEAD; k++) yield this.baseUrl(mod(current + k * this.direction, n));
        for (let k = 1; k <= WINDOW_BEHIND; k++) yield this.baseUrl(mod(current - k * this.direction, n));
        if (this.zoom > 1) {
          for (const j of [mod(current + this.direction, n), mod(current - this.direction, n)]) {
            const url = this.zoomUrl(j);
            if (url) yield url;
          }
        }
      }
    }
  }

  /** Pool: how much this viewer's requests matter now (0: none to make). */
  priority(): number {
    if (this.destroyed || !this.pageVisible) return 0;
    if (this.visible && this.interacted) return 3;
    if (this.visible) return 2;
    // Near the screen but not on it yet: only the first frame, so it is there when it scrolls in.
    return this.downloads.size === 0 ? 1 : 0;
  }

  /** Pool: the next request to make, or null. */
  take(): (() => Promise<void>) | null {
    if (this.destroyed) return null;
    const now = performance.now();
    for (const url of this.wanted()) {
      if (this.downloads.has(url) || this.inFlight.has(url)) continue;
      const failure = this.failures.get(url);
      if (failure && (failure.count >= 3 || failure.until > now)) continue;
      return () => this.download(url);
    }
    return null;
  }

  /** Pool: a bigger share of memory for viewers on screen. */
  weight(): number {
    return this.visible && this.pageVisible ? 3 : 1;
  }

  // ---------------------------------------------------------------------------
  // Downloading and decoding
  // ---------------------------------------------------------------------------

  private async download(url: string): Promise<void> {
    const key = this.urlKeys.get(url);
    const index = key === undefined ? undefined : this.keyIndex.get(key);
    if (key === undefined || index === undefined) return;
    const frame = this.frames[index];
    const controller = new AbortController();
    this.inFlight.set(url, controller);
    this.counters.requests++;
    try {
      let blob: Blob | null = null;
      if (!this.useImages) {
        try {
          const response = await fetch(url, { signal: controller.signal, mode: "cors", credentials: "omit" });
          if (response.status === 404 || response.status === 410) throw new MissingFile();
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          blob = await response.blob();
        } catch (error) {
          // A network that won't let scripts read the images (no CORS): draw them from <img> instead.
          if (error instanceof TypeError && !controller.signal.aborted && ++this.networkErrors >= 2 && this.downloads.size === 0) {
            this.useImages = true;
          }
          throw error;
        }
      }
      if (this.destroyed) return;
      const bytes = blob?.size ?? 0;
      this.counters.bytes += bytes;
      this.addDownload(url, { key, blob, bytes, width: this.widthOf(url, frame) });
      this.failures.delete(url);
      this.trimDownloads();
      this.pumpDecodes();
    } catch (error) {
      if (this.destroyed || controller.signal.aborted) return;
      this.counters.failed++;
      if (error instanceof MissingFile && !this.missingReported) {
        this.missingReported = true;
        this.onMissing?.();
      }
      const previous = this.failures.get(url)?.count ?? 0;
      this.failures.set(url, { count: error instanceof MissingFile ? 3 : previous + 1, until: performance.now() + 800 * 2 ** previous });
      if (previous + 1 < 3) setTimeout(kick, 800 * 2 ** previous + 10);
      this.onReady();
    } finally {
      this.inFlight.delete(url);
    }
  }

  /** The widest decoded copy of frame `i` (when zoomed out, a big one is still fine to draw). */
  private bestDecoded(i: number): Decoded | null {
    const frame = this.frames[i];
    if (!frame) return null;
    let best: Decoded | null = null;
    for (const entry of this.decodedOf.get(frame.full) ?? []) if (!best || entry.width > best.width) best = entry;
    return best;
  }

  /** The best downloaded file of frame `i` for now: zoomed, then base, then quick. */
  private bestDownload(i: number): string | null {
    const zoomed = this.zoomUrl(i);
    if (zoomed && this.downloads.has(zoomed)) return zoomed;
    const base = this.baseUrl(i);
    if (this.downloads.has(base)) return base;
    const quick = this.quickUrl(i);
    if (quick && this.downloads.has(quick)) return quick;
    let widest: string | null = null;
    for (const url of this.downloadsOf.get(this.frames[i].full) ?? []) {
      if (!widest || this.downloads.get(url)!.width > this.downloads.get(widest)!.width) widest = url;
    }
    return widest;
  }

  /** The order frames are worth keeping decoded: the one on screen, then ahead, then behind (2 to 1). */
  private decodeOrder(): number[] {
    const n = this.frames.length;
    const order = [this.position];
    for (let k = 1; order.length < n; k++) {
      order.push(mod(this.position + k * this.direction, n));
      if (k % 2 === 0 && order.length < n) order.push(mod(this.position - (k / 2) * this.direction, n));
    }
    return [...new Set(order)];
  }

  /** Pixels wide to decode a file at: as shown (or zoomed), never wider than the file. */
  private decodeWidth(url: string, fileWidth: number): number {
    const zoomed = this.zoom > 1 && url === this.zoomUrl(this.position);
    const wanted = Math.max(1, Math.round(this.needed * (zoomed ? this.zoom : 1)));
    return Math.min(fileWidth, this.needed > 0 ? wanted : fileWidth);
  }

  private pumpDecodes(): void {
    if (this.destroyed) return;
    const budget = shareOf(this);
    // Nothing more than the frame on screen while out of sight.
    const limit = this.visible && this.pageVisible ? this.frames.length : 1;
    const order = this.decodeOrder().slice(0, limit);
    for (const i of order) {
      if (this.decoding.size >= MAX_DECODES) return;
      const url = this.bestDownload(i);
      if (!url || this.decoding.has(url)) continue;
      const download = this.downloads.get(url)!;
      const target = this.decodeWidth(url, download.width);
      const have = this.bestDecoded(i);
      if (have && have.width >= target * 0.9) continue;
      // Only as many as the budget holds (the rest is decoded when the turn gets near them).
      const bytes = target * Math.round((target * this.height) / this.width) * 4;
      if (i !== this.position && this.decodedBytes + bytes > budget && !this.canMakeRoom(i, bytes, order)) return;
      void this.decode(url, download, target);
    }
  }

  /** Whether freeing frames further down the order than `i` makes room for `bytes`. */
  private canMakeRoom(i: number, bytes: number, order: number[]): boolean {
    const rank = new Map(order.map((frame, k) => [frame, k]));
    const mine = rank.get(i) ?? Infinity;
    let freeable = 0;
    for (const entry of this.decoded.values()) {
      const index = this.keyIndex.get(entry.key);
      const r = index === undefined ? Infinity : (rank.get(index) ?? Infinity);
      if (r > mine && entry.url !== this.drawn) freeable += entry.bytes;
    }
    return this.decodedBytes - freeable + bytes <= shareOf(this);
  }

  private async decode(url: string, download: Download, width: number): Promise<void> {
    this.decoding.add(url);
    try {
      const height = Math.max(1, Math.round((width * this.height) / this.width));
      const resize = width < download.width * 0.95 ? ({ resizeWidth: width, resizeHeight: height, resizeQuality: "high" } as const) : undefined;
      let image: ImageBitmap;
      if (download.blob) {
        image = await createImageBitmap(download.blob, resize);
      } else {
        const element = new Image();
        element.decoding = "async";
        element.src = url;
        await element.decode();
        image = await createImageBitmap(element, resize);
      }
      if (this.destroyed || !this.keyIndex.has(download.key)) {
        image.close();
        return;
      }
      const previous = this.decoded.get(url);
      // Drawing is synchronous, so even the copy on screen can be replaced at once.
      if (previous) this.removeDecoded(previous);
      this.addDecoded({ key: download.key, url, image, width: image.width, bytes: image.width * image.height * 4, used: performance.now() });
      this.trim();
      this.onReady();
    } catch {
      // A broken file: counted as failed, the nearest frame is shown instead.
      this.counters.failed++;
      this.removeDownload(url);
      this.failures.set(url, { count: 3, until: Infinity });
    } finally {
      this.decoding.delete(url);
      this.pumpDecodes();
    }
  }

  /** Frees decoded frames over the budget, least useful first; never the one on screen. */
  private trim(budget = shareOf(this)): void {
    if (this.decodedBytes <= budget) return;
    const rank = new Map(this.decodeOrder().map((frame, k) => [frame, k]));
    const victims = [...this.decoded.values()]
      .filter((entry) => entry.url !== this.drawn)
      .sort((a, b) => {
        const ra = rank.get(this.keyIndex.get(a.key) ?? -1) ?? Infinity;
        const rb = rank.get(this.keyIndex.get(b.key) ?? -1) ?? Infinity;
        return rb - ra || a.used - b.used;
      });
    for (const entry of victims) {
      if (this.decodedBytes <= budget) break;
      this.removeDecoded(entry);
    }
  }

  /** Downloaded files are small, but not free: past 96 MB the least useful are dropped (the browser's cache keeps them). */
  private trimDownloads(): void {
    let total = 0;
    for (const download of this.downloads.values()) total += download.bytes;
    if (total <= 96 * MiB) return;
    const keep = this.wantedFrames();
    for (const [url, download] of this.downloads) {
      if (total <= 80 * MiB) break;
      const index = this.keyIndex.get(download.key);
      if (index !== undefined && keep.has(index)) continue;
      this.removeDownload(url);
      total -= download.bytes;
    }
  }

  private scheduleTrim(): void {
    if (this.trimTimer) clearTimeout(this.trimTimer);
    this.trimTimer = null;
    if (this.visible && this.pageVisible) return;
    // Out of sight for a while: keep only the frame on screen decoded.
    this.trimTimer = setTimeout(() => this.trim(0), TRIM_AFTER_MS);
  }
}
