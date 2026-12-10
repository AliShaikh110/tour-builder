import { ladderWidth, networkInfo, resizesOnDelivery, variantUrl } from "./delivery";

// Loading a spin's frames for the viewer, so that a spin of up to 360 frames is never all
// downloaded, nor all decoded, for a visitor who doesn't need it.
//
// Downloading happens in stages that add up (1 → 36 → 120 → all, fewer stages for fewer frames):
//   - the frame on screen first (the server-rendered poster when there is one, else a small
//     copy, then one the size it is shown);
//   - then frames spread evenly round the turn, so the first drag already turns all the way
//     round: only once the viewer is on screen, and the visitor shows interest (pointer over it,
//     focus, a tap) or the spin turns by itself;
//   - once the visitor turns it (a real horizontal drag, not a page scroll): the frames next to
//     the one on screen, ahead in the direction of turning first (more the faster it turns);
//   - the next stages only as the visitor keeps turning: 120 after a quarter turn, every frame
//     after a whole turn. Data Saver and slow connections stop at 120.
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
  /** How much of a turn the visitor has turned by hand. */
  turned: number;
  /** Requests stopped because the viewer went out of sight. */
  aborted: number;
  /** Downloaded files kept, and how much may be kept. */
  downloadBytes: number;
  downloadBudgetBytes: number;
  /** The server-rendered poster served as the first frame. */
  posterUsed: boolean;
  /** Inside an <iframe>, and on a data-saving or slow connection. */
  iframe: boolean;
  saver: boolean;
}

const MAX_REQUESTS = 6;
const MAX_REQUESTS_PER_VIEWER = 4;
const MAX_DECODES = 2;
const STAGE_SIZES = [1, 36, 120];
/** How much of a turn the visitor must have turned (by hand) for each stage after the first: 120 frames, then every frame. */
const STAGE_TURNS = [0, 0, 0.25, 1];
/** Data Saver and slow connections never go past this many frames. */
const SAVER_MAX_FRAMES = 120;
/** A small copy of the frame on screen, shown first while its full-size one loads. */
const QUICK_WIDTH = 320;
/** Frames loaded next to the one on screen once the visitor turns it: ahead (more the faster it turns), and behind. */
const NEAR_AHEAD_MIN = 6;
const NEAR_AHEAD_MAX = 24;
const NEAR_BEHIND = 3;
/** Seconds of turning at the current speed to load ahead. */
const LOOKAHEAD_SECONDS = 0.35;
const SAVER_NEAR_AHEAD = 4;
const SAVER_NEAR_BEHIND = 2;
/**
 * The formats asked for. ImageKit picks a resized copy's format from Accept, and fetch() sends a
 * bare wildcard (any type), which gets JPEG: about 1.6 times the bytes of WebP. WebP decodes in every browser that
 * runs the viewer (the stored frames are WebP) and faster than AVIF, which matters when frames
 * are decoded quickly while turning. (A CORS-safelisted header: no preflight request.)
 */
const FRAME_ACCEPT = "image/webp,*/*;q=0.8";
/** A spin that turns by itself loads its first stage once it has been on screen this long (ms). */
const AUTOPLAY_DWELL_MS = 600;
/** With Data Saver, frames next to the one on screen load only below this speed (frames a second). */
const SAVER_SLOW_FPS = 12;
/** How long to wait for the server-rendered poster before loading the first frame anyway. */
const POSTER_WAIT_MS = 4000;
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

/**
 * The frames of each stage, each stage holding the ones before it: the start frame, then 36
 * spread evenly round the turn, then the widest gaps filled in until there are 120, then all.
 * So the stages really add up to 1, 36, 120 and n files.
 */
export function nestedStages(n: number, sizes: number[], start: number): number[][] {
  if (!n) return sizes.map(() => []);
  const chosen = new Set<number>([mod(start, n)]);
  const stages: number[][] = [];
  for (const [s, size] of sizes.entries()) {
    if (s === 1) for (const i of evenlySpread(n, size, start)) chosen.add(i);
    // Fill the widest gaps (between neighbours round the circle) until the stage has `size` frames:
    // every gap of the widest width gets its middle filled before narrower ones, so spacing stays even.
    while (chosen.size < Math.min(size, n)) {
      const sorted = [...chosen].sort((a, b) => mod(a - start, n) - mod(b - start, n));
      const gaps = sorted.map((from, k) => ({ from, gap: mod(sorted[(k + 1) % sorted.length] - from, n) || n }));
      const widest = Math.max(...gaps.map((g) => g.gap));
      if (widest < 2) break;
      for (const { from, gap } of gaps) {
        if (chosen.size >= Math.min(size, n)) break;
        if (gap === widest) chosen.add(mod(from + Math.floor(gap / 2), n));
      }
    }
    stages.push([...chosen]);
  }
  return stages;
}

/** How many frames each stage adds up to, for a spin of `n` frames: 1, 36, 120 (those below n), then n. */
export function stageSizes(n: number): number[] {
  if (n <= 1) return [n];
  return [...STAGE_SIZES.filter((s) => s < n), n];
}

export interface DeviceInfo {
  /** navigator.deviceMemory (Chrome, Edge, Android), in GB. */
  memoryGB: number | undefined;
  /** A touch screen: a phone or tablet when the memory isn't reported (Safari, Firefox). */
  coarse: boolean;
  /** Inside an <iframe> (an embed on another site): one of maybe several spins on the host page. */
  iframe: boolean;
}

export function deviceInfo(): DeviceInfo {
  const memory = (globalThis.navigator as Navigator & { deviceMemory?: number } | undefined)?.deviceMemory;
  const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  let iframe = false;
  try {
    iframe = typeof window !== "undefined" && window.self !== window.top;
  } catch {
    iframe = true;
  }
  return { memoryGB: memory, coarse, iframe };
}

/**
 * What a device can spare for one document's spins: decoded frames (width × height × 4 bytes
 * each) and downloaded files. An embed gets half, as each embed on a host page is a document of
 * its own and they don't share one budget.
 */
export function budgetsFor({ memoryGB, coarse, iframe }: DeviceInfo): { decoded: number; downloads: number } {
  const gigabytes = memoryGB ?? (coarse ? 3 : 8);
  let decoded = Math.max(48 * MiB, Math.min(256 * MiB, gigabytes * 32 * MiB));
  let downloads = Math.max(24 * MiB, Math.min(96 * MiB, gigabytes * 12 * MiB));
  if (iframe) {
    decoded = Math.max(32 * MiB, decoded / 2);
    downloads = Math.max(16 * MiB, downloads / 2);
  }
  return { decoded, downloads };
}

/** Bytes of decoded frames a device can spare for one page's spins. */
export function decodedBudget(): number {
  return budgetsFor(deviceInfo()).decoded;
}

/** Bytes of downloaded files one viewer keeps (the browser's cache has them too). */
export function downloadBudget(): number {
  return budgetsFor(deviceInfo()).downloads;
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
  // Data Saver switched on or off, or the connection got slower or faster.
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  connection?.addEventListener?.("change", () => {
    for (const loader of loaders) loader.networkChanged();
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

/**
 * The pixel width of the file an <img> shows. With srcset and sizes, naturalWidth is scaled by the
 * chosen file's density (a 619 px file shown 366 px wide reads 366), so the file's "w" is used.
 */
export function shownFileWidth(element: HTMLImageElement): number {
  const shown = element.currentSrc || element.src;
  // Candidates are separated by a comma and a space (ImageKit's URLs have commas of their own).
  for (const candidate of (element.srcset || "").split(/,\s+/)) {
    const [src, descriptor] = candidate.trim().split(/\s+/);
    if (!src || !descriptor?.endsWith("w")) continue;
    try {
      if (new URL(src, document.baseURI).href === shown) return Number.parseInt(descriptor, 10) || element.naturalWidth;
    } catch {
      // Not a URL: not the one shown.
    }
  }
  return element.naturalWidth;
}

interface Download {
  /** Which frame (its stored file), so a decoded copy is found again after reordering. */
  key: string;
  blob: Blob | null;
  /** An image already on the page (the poster), decoded from instead of a download. */
  element?: HTMLImageElement;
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
  /** The spin turns by itself: the first stage loads once it has been on screen for a moment. */
  autoplay: boolean;
  /** How long a spin that turns by itself must be on screen before its first stage loads (ms). */
  dwellMs?: number;
  /** A frame became drawable. */
  onReady: () => void;
  /** A frame's file is gone (the spin was changed since it was opened). */
  onMissing?: () => void;
  /** The start frame as a server-rendered <img>: used as the first frame instead of downloading it again. */
  poster?: HTMLImageElement | null;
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
  private readonly dwellMs: number;
  /** When it last came on screen (performance.now()). */
  private visibleSince = 0;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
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
  private counters = { requests: 0, failed: 0, bytes: 0, aborted: 0 };
  /** Turns the visitor has turned by hand (0.25: a quarter turn), and their latest moves (for the speed). */
  private turned = 0;
  private recent: { t: number; frames: number }[] = [];
  private posterState: "none" | "pending" | "used" | "failed" = "none";
  /** The last width given to setDisplayWidth, to work it out again when the network changes. */
  private shownPixels = 0;

  constructor(options: FrameLoaderOptions) {
    this.width = options.width;
    this.height = options.height;
    this.quality = options.quality;
    this.autoplay = options.autoplay;
    this.dwellMs = options.dwellMs ?? AUTOPLAY_DWELL_MS;
    this.onReady = options.onReady;
    this.onMissing = options.onMissing;
    this.setFrames(options.frames, options.startIndex, options.autoplay);
    loaders.add(this);
    if (options.poster) this.adoptPoster(options.poster);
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
    this.stages = nestedStages(n, this.sizes, this.start);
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

  /** The frame on screen, and which way the turn is going; `byVisitor`: turned by hand, not by itself. */
  setPosition(index: number, direction: 1 | -1, byVisitor = false): void {
    if (index === this.position && direction === this.direction) return;
    const n = this.frames.length;
    if (byVisitor && this.interacted && n) {
      const step = Math.abs(index - this.position);
      const frames = Math.min(step, n - step);
      this.turned += frames / n;
      this.recent.push({ t: performance.now(), frames });
      if (this.recent.length > 64) this.recent.shift();
    }
    this.position = index;
    this.direction = direction;
    kick();
    this.pumpDecodes();
  }

  /** The frame is drawn `pixels` wide (CSS pixels × device pixel ratio). */
  setDisplayWidth(pixels: number): void {
    this.shownPixels = pixels;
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
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
    this.dwellTimer = null;
    if (visible) {
      this.visibleSince = performance.now();
      // Turning by itself: its first frames once it has stayed on screen (checked again then).
      if (this.autoplay) this.dwellTimer = setTimeout(kick, this.dwellMs + 10);
    }
    this.scheduleTrim();
    if (visible) this.pumpDecodes();
    else this.abortOutOfSight();
    kick();
  }

  pageShown(visible: boolean): void {
    this.pageVisible = visible;
    this.scheduleTrim();
    if (visible) this.pumpDecodes();
    else this.abortOutOfSight();
  }

  /** The connection changed (Data Saver, speed): sizes and stages follow. */
  networkChanged(): void {
    if (this.shownPixels > 0) this.setDisplayWidth(this.shownPixels);
    kick();
  }

  /** The visitor turned it by hand (or zoomed): the frames near the one on screen load, and the next stages as the turning goes on. */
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
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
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
      turned: Math.round(this.turned * 100) / 100,
      aborted: this.counters.aborted,
      downloadBytes: this.downloadBytes(),
      downloadBudgetBytes: Math.round(downloadBudget()),
      posterUsed: this.posterState === "used",
      iframe: deviceInfo().iframe,
      saver: this.saver(),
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

  /** A data-saving or slow connection (or a browser asked for less data): load as little as will do. */
  private saver(): boolean {
    const { saveData, slow } = networkInfo();
    return saveData || slow;
  }

  /** How far through the stages loading may go now. */
  private level(): number {
    const last = this.sizes.length - 1;
    const first = Math.min(1, last);
    if (this.interacted) {
      // The next stages only as the visitor keeps turning it.
      let level = first;
      for (let s = 2; s <= last; s++) if (this.turned >= STAGE_TURNS[Math.min(s, STAGE_TURNS.length - 1)]) level = s;
      return Math.min(level, this.saver() ? this.saverCap() : last);
    }
    if (!this.visible || !this.pageVisible) return 0;
    // Without interaction: only the first frame (the poster) until the visitor shows interest
    // (pointer over it, focus, a tap); a spin that turns by itself needs its first spread to turn.
    if (this.intent) return first;
    // Turning by itself, once it has stayed on screen a moment: a visitor scrolling past doesn't pay for it.
    if (this.autoplay && !this.saver() && performance.now() - this.visibleSince >= this.dwellMs) return first;
    return 0;
  }

  /** The last stage of at most SAVER_MAX_FRAMES frames. */
  private saverCap(): number {
    let cap = Math.min(1, this.sizes.length - 1);
    this.sizes.forEach((size, s) => {
      if (size <= SAVER_MAX_FRAMES) cap = Math.max(cap, s);
    });
    return cap;
  }

  /** The frame loading centres on: the one on screen after an interaction, the start frame before. */
  private focus(): number {
    return this.interacted ? this.position : this.start;
  }

  /** How fast the visitor is turning it, in frames a second (over the last 0.4 s). */
  private speed(): number {
    const now = performance.now();
    while (this.recent.length && now - this.recent[0].t > 400) this.recent.shift();
    if (!this.recent.length) return 0;
    const frames = this.recent.reduce((sum, move) => sum + move.frames, 0);
    return (frames * 1000) / Math.max(100, now - this.recent[0].t);
  }

  /** The frames next to `current` worth having once the visitor turns it: the first few ahead, then the rest. */
  private nearFrames(current: number): { first: number[]; rest: number[] } {
    const n = this.frames.length;
    const saver = this.saver();
    // Data Saver: the frames in between only where the visitor slows down to look; turning fast,
    // the stages loaded so far stand in.
    if (saver && this.speed() > SAVER_SLOW_FPS) return { first: [], rest: [] };
    const wantedAhead = saver ? SAVER_NEAR_AHEAD : Math.min(NEAR_AHEAD_MAX, Math.max(NEAR_AHEAD_MIN, Math.round(this.speed() * LOOKAHEAD_SECONDS)));
    const ahead = Math.min(wantedAhead, Math.max(0, n - 1));
    const behind = Math.min(saver ? SAVER_NEAR_BEHIND : NEAR_BEHIND, Math.max(0, n - 1 - ahead));
    const front = Array.from({ length: ahead }, (_, k) => mod(current + (k + 1) * this.direction, n));
    const back = Array.from({ length: behind }, (_, k) => mod(current - (k + 1) * this.direction, n));
    return { first: front.slice(0, 3), rest: [...front.slice(3), ...back] };
  }

  private wantedFrames(): Set<number> {
    const current = this.focus();
    const set = new Set<number>([current]);
    const level = this.level();
    for (let s = 0; s <= level && s < this.stages.length; s++) for (const i of this.stages[s]) set.add(i);
    if (this.interacted && this.frames.length) {
      const near = this.nearFrames(current);
      for (const i of [...near.first, ...near.rest]) set.add(i);
    }
    return set;
  }

  /** Circular distance, counting frames behind the turning direction as further away. */
  private distance(i: number): number {
    const n = this.frames.length;
    const ahead = this.direction > 0 ? mod(i - this.position, n) : mod(this.position - i, n);
    return Math.min(ahead, (n - ahead) * 1.6);
  }

  private byDistance(frames: number[]): number[] {
    return [...frames].sort((a, b) => this.distance(a) - this.distance(b));
  }

  private hasDownload(i: number): boolean {
    const frame = this.frames[i];
    return Boolean(frame && this.downloadsOf.get(frame.full)?.size);
  }

  /** The width a frame's file should have now (the CDN copy asked for, or the preview or stored file). */
  private targetWidth(): number {
    if (this.cdn) return Math.min(this.width, this.variant ?? this.width);
    const previewEnough = this.neededMax > 0 && this.neededMax <= this.thumbWidth() * 1.15;
    return previewEnough ? this.thumbWidth() : this.width;
  }

  /** Frame `i` has a file about as wide as needed (the poster may be one: then it isn't fetched again). */
  private sharpEnough(i: number): boolean {
    const frame = this.frames[i];
    if (!frame) return true;
    const target = this.targetWidth();
    for (const url of this.downloadsOf.get(frame.full) ?? []) if ((this.downloads.get(url)?.width ?? 0) >= target * 0.9) return true;
    return false;
  }

  /** Frame `i`'s file at the size shown, unless it has one already. */
  private *need(i: number): Generator<string> {
    if (!this.sharpEnough(i)) yield this.baseUrl(i);
  }

  /** Every file wanted now, most important first. */
  private *wanted(): Generator<string> {
    const n = this.frames.length;
    if (!n || this.variant === undefined) return;
    // The frame on screen comes first once the visitor turns it. Turning by itself it doesn't: the
    // spread of the first stage stands in, so a visitor who only watches never loads every frame.
    const current = this.focus();
    // A quick small copy first, only before anything is on screen and when there is no poster.
    if (this.downloads.size === 0 && (this.posterState === "none" || this.posterState === "failed")) {
      const quick = this.quickUrl(current);
      if (quick) yield quick;
    }
    // Data Saver, turning fast: the frame on screen now is passed before it would arrive.
    const rushing = this.interacted && this.saver() && this.speed() > SAVER_SLOW_FPS;
    if (!rushing) yield* this.need(current);
    const zoomed = this.zoomUrl(current);
    if (zoomed) yield zoomed;
    const level = this.level();
    // Once turned by hand: the next few frames in the direction of the turn before anything else.
    const near = this.interacted ? this.nearFrames(current) : { first: [], rest: [] };
    for (const i of near.first) yield* this.need(i);
    if (level >= 1) for (const i of this.byDistance(this.stages[1])) yield* this.need(i);
    for (const i of near.rest) yield* this.need(i);
    if (this.interacted && this.zoom > 1) {
      for (const j of [mod(current + this.direction, n), mod(current - this.direction, n)]) {
        const url = this.zoomUrl(j);
        if (url) yield url;
      }
    }
    for (let s = 2; s <= level; s++) for (const i of this.byDistance(this.stages[s])) yield* this.need(i);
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
    // The poster is on its way: it is the first frame, so nothing is fetched until it is in.
    if (this.destroyed || this.posterState === "pending") return null;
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
          const response = await fetch(url, { signal: controller.signal, mode: "cors", credentials: "omit", headers: { Accept: FRAME_ACCEPT } });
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
      } else if (download.element) {
        // Exactly the size budgeted for (an <img> may report another size than its file's).
        image = await createImageBitmap(download.element, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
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
      // An <img> already decoded can resolve at once: let the page breathe before the next decode,
      // so no decode-and-evict cycle can ever hold up the page.
      if (download.element) setTimeout(() => this.pumpDecodes(), 0);
      else this.pumpDecodes();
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

  private downloadBytes(): number {
    let total = 0;
    for (const download of this.downloads.values()) total += download.bytes;
    return total;
  }

  /** Downloaded files are small, but not free: past the device's budget the least useful are dropped (the browser's cache keeps them). */
  private trimDownloads(): void {
    let total = this.downloadBytes();
    const budget = downloadBudget();
    if (total <= budget) return;
    const keep = this.wantedFrames();
    for (const [url, download] of this.downloads) {
      if (total <= budget * 0.8) break;
      const index = this.keyIndex.get(download.key);
      if (index !== undefined && keep.has(index)) continue;
      this.removeDownload(url);
      total -= download.bytes;
    }
  }

  /** Out of sight: requests other than for the frame on screen are stopped (they start again when it is back). */
  private abortOutOfSight(): void {
    if (this.visible && this.pageVisible) return;
    const keep = this.frames[this.focus()]?.full;
    for (const [url, controller] of this.inFlight) {
      if (this.urlKeys.get(url) === keep) continue;
      controller.abort();
      this.counters.aborted++;
    }
  }

  /** Uses the server-rendered poster <img> as the start frame's file, once it has loaded. */
  private adoptPoster(element: HTMLImageElement): void {
    this.posterState = "pending";
    const settle = (loaded: boolean) => {
      if (this.posterState !== "pending" || this.destroyed) return;
      const url = element.currentSrc || element.src;
      const key = this.frames[this.start]?.full;
      if (loaded && url && key && element.naturalWidth > 0) {
        this.posterState = "used";
        this.remember(url, key);
        this.addDownload(url, { key, blob: null, element, bytes: 0, width: Math.min(shownFileWidth(element), this.width) });
        this.pumpDecodes();
      } else {
        this.posterState = "failed";
      }
      kick();
    };
    if (element.complete) return settle(element.naturalWidth > 0);
    element.addEventListener("load", () => settle(true), { once: true });
    element.addEventListener("error", () => settle(false), { once: true });
    setTimeout(() => settle(element.complete && element.naturalWidth > 0), POSTER_WAIT_MS);
  }

  private scheduleTrim(): void {
    if (this.trimTimer) clearTimeout(this.trimTimer);
    this.trimTimer = null;
    if (this.visible && this.pageVisible) return;
    // Out of sight for a while: keep only the frame on screen decoded.
    this.trimTimer = setTimeout(() => this.trim(0), TRIM_AFTER_MS);
  }
}
