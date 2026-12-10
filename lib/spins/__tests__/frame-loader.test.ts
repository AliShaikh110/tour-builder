import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { budgetsFor, evenlySpread, FrameLoader, nestedStages, shownFileWidth, stageSizes, type LoaderFrame } from "../frame-loader";
import { ladderWidth, variantUrl } from "../delivery";

// The viewer's loading, with fake downloads and decoding: which files it asks for, when, and how
// much it keeps decoded.

describe("stages", () => {
  it("adds up to 1, 36, 120 and then every frame, skipping stages a spin doesn't reach", () => {
    expect(stageSizes(36)).toEqual([1, 36]);
    expect(stageSizes(72)).toEqual([1, 36, 72]);
    expect(stageSizes(120)).toEqual([1, 36, 120]);
    expect(stageSizes(180)).toEqual([1, 36, 120, 180]);
    expect(stageSizes(360)).toEqual([1, 36, 120, 360]);
    expect(stageSizes(24)).toEqual([1, 24]);
  });

  it("builds each stage on the one before, so they really add up to 1, 36, 120 and every frame", () => {
    for (const [n, start] of [[360, 0], [360, 17], [180, 5], [120, 0], [72, 3]]) {
      const sizes = stageSizes(n);
      const stages = nestedStages(n, sizes, start);
      stages.forEach((stage, s) => {
        expect(new Set(stage).size).toBe(sizes[s]);
        if (s > 0) for (const i of stages[s - 1]) expect(stage).toContain(i);
      });
      expect(stages[0]).toEqual([start]);
    }
    // The 120 of 360: no gap wider than 5 frames (a 36-frame stage leaves gaps of 10).
    const sorted = [...nestedStages(360, [1, 36, 120, 360], 0)[2]].sort((a, b) => a - b);
    const gaps = sorted.map((v, k) => (k + 1 < sorted.length ? sorted[k + 1] : sorted[0] + 360) - v);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5);
  });

  it("spreads a stage evenly round the turn from the start frame", () => {
    expect(evenlySpread(360, 36, 0)).toEqual(Array.from({ length: 36 }, (_, k) => k * 10));
    expect(evenlySpread(360, 36, 5)[1]).toBe(15);
    expect(new Set(evenlySpread(120, 36, 0)).size).toBe(36);
  });
});

describe("CDN sizes", () => {
  const url = "https://ik.imagekit.io/demo/tr:orig-true/spins/a/1.webp";

  it("asks for a few fixed widths, never wider than the stored frame", () => {
    expect(ladderWidth(500, 1080)).toBe(640);
    expect(ladderWidth(1000, 1080)).toBeNull();
    expect(ladderWidth(3000, 4000)).toBeNull();
    expect(variantUrl(url, 640, 82)).toBe("https://ik.imagekit.io/demo/tr:w-640,q-82/spins/a/1.webp");
    expect(variantUrl(url, null, 82)).toBe(url);
    // Storage without a CDN keeps its address.
    expect(variantUrl("http://localhost:4000/uploads/spins/a/1.webp", 640, 82)).toBe("http://localhost:4000/uploads/spins/a/1.webp");
  });
});

describe("memory budgets", () => {
  const MiB = 1024 * 1024;
  it("scale with the device's memory, within limits", () => {
    expect(budgetsFor({ memoryGB: 2, coarse: true, iframe: false })).toEqual({ decoded: 64 * MiB, downloads: 24 * MiB });
    expect(budgetsFor({ memoryGB: 8, coarse: false, iframe: false })).toEqual({ decoded: 256 * MiB, downloads: 96 * MiB });
    expect(budgetsFor({ memoryGB: 0.5, coarse: true, iframe: false })).toEqual({ decoded: 48 * MiB, downloads: 24 * MiB });
    // Safari and Firefox don't say: a phone is taken for 3 GB, a computer for 8.
    expect(budgetsFor({ memoryGB: undefined, coarse: true, iframe: false }).decoded).toBe(96 * MiB);
  });

  it("are halved inside an embed, which shares the device with the host page and other embeds", () => {
    expect(budgetsFor({ memoryGB: 8, coarse: false, iframe: true })).toEqual({ decoded: 128 * MiB, downloads: 48 * MiB });
    expect(budgetsFor({ memoryGB: 2, coarse: true, iframe: true })).toEqual({ decoded: 32 * MiB, downloads: 16 * MiB });
  });
});

// ---------------------------------------------------------------------------

let requested: string[] = [];
let missing = new Set<string>();

beforeEach(() => {
  requested = [];
  missing = new Set();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requested.push(url);
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // A plain object: jsdom's Blob doesn't go into Node's Response.
    if (missing.has(url)) return { ok: false, status: 404, blob: async () => new Blob() };
    return { ok: true, status: 200, blob: async () => new Blob([new Uint8Array(50_000)], { type: "image/webp" }) };
  });
  vi.stubGlobal("createImageBitmap", async (_blob: Blob, options?: { resizeWidth?: number; resizeHeight?: number }) => ({
    width: options?.resizeWidth ?? 800,
    height: options?.resizeHeight ?? 800,
    close: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const localFrames = (n: number): LoaderFrame[] =>
  Array.from({ length: n }, (_, i) => ({ full: `http://api.test/uploads/spins/s/${i}.webp`, thumb: `http://api.test/uploads/spins/s/${i}-p.webp` }));
const cdnFrames = (n: number): LoaderFrame[] =>
  Array.from({ length: n }, (_, i) => ({ full: `https://ik.imagekit.io/demo/tr:orig-true/spins/s/${i}.webp`, thumb: null }));

/** Lets the loader run until it stops asking for files. */
async function settle(loader: FrameLoader) {
  let quiet = 0;
  let last = -1;
  for (let i = 0; i < 2000 && quiet < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    const { requests, inFlight } = loader.stats();
    quiet = requests === last && inFlight === 0 ? quiet + 1 : 0;
    last = requests;
  }
}

function makeLoader(frames: LoaderFrame[], { autoplay = false, size = 800, shown = 600, poster = null as HTMLImageElement | null, dwellMs = 0 } = {}) {
  const loader = new FrameLoader({ frames, width: size, height: size, quality: 82, startIndex: 0, autoplay, onReady: () => undefined, poster, dwellMs });
  loader.setDisplayWidth(shown);
  return loader;
}

/** The visitor drags it round by hand, `frames` frames forward one at a time, letting loading catch up as it goes. */
async function turnByHand(loader: FrameLoader, from: number, frames: number, n: number) {
  loader.interact();
  for (let k = 1; k <= frames; k++) {
    loader.setPosition((from + k) % n, 1, true);
    if (k % 6 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const frameNumber = (url: string) => Number(/\/(\d+)(-p)?\.webp$/.exec(url)![1]);

/** Pretends the browser reports Data Saver (navigator.connection.saveData). */
function dataSaver(on: boolean) {
  if (on) Object.defineProperty(globalThis.navigator, "connection", { value: { saveData: true, effectiveType: "4g" }, configurable: true });
  else delete (globalThis.navigator as { connection?: unknown }).connection;
}

const loaders: FrameLoader[] = [];
afterEach(() => {
  for (const loader of loaders.splice(0)) loader.destroy();
});
function track(loader: FrameLoader) {
  loaders.push(loader);
  return loader;
}

describe("FrameLoader", () => {
  it("loads only the first frame while the viewer is off screen", async () => {
    const loader = track(makeLoader(localFrames(360)));
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(1);
  });

  it("gives a visitor who shows no interest only the first frame, and 36 spread round the turn once they do", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(1);
    expect(loader.stats().stage).toBe(0);
    loader.showIntent();
    await settle(loader);
    const stats = loader.stats();
    expect(stats.framesLoaded).toBe(36);
    expect(stats.stage).toBe(1);
    // Every file asked for once.
    expect(new Set(requested).size).toBe(requested.length);
  });

  it("doesn't follow a spin turning by itself frame by frame: its first stage stands in", async () => {
    const loader = track(makeLoader(localFrames(360), { autoplay: true }));
    loader.setVisible(true);
    for (let position = 0; position < 360; position += 7) {
      loader.setPosition(position, 1);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(36);
    // Every frame still has something to draw.
    expect(loader.frameFor(123)).not.toBeNull();
  });

  it("never loads every frame of a 36-frame spin for a visitor who shows no interest", async () => {
    const loader = track(makeLoader(localFrames(36)));
    loader.setVisible(true);
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(1);
    loader.showIntent();
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(36);
  });

  it("after a first small drag loads the frames next to it, not the rest of the spin", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
    loader.showIntent();
    await settle(loader);
    // It had turned by itself to frame 105 when the visitor took hold and dragged it one frame on.
    loader.setPosition(105, 1);
    const before = requested.length;
    loader.interact();
    loader.setPosition(106, 1, true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The frame on screen and the ones just ahead of the turn come first.
    const next = requested.slice(before, before + 4).map(frameNumber);
    expect(next).toEqual([106, 107, 108, 109]);
    await settle(loader);
    const stats = loader.stats();
    // The first stage (36) plus the frames round 105: nowhere near 360.
    expect(stats.framesLoaded).toBeGreaterThan(36);
    expect(stats.framesLoaded).toBeLessThan(60);
    expect(stats.stage).toBe(1);
    expect(new Set(requested).size).toBe(requested.length);
  });

  it("loads 120 frames after a quarter turn by hand, and every frame only after a whole turn", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
    await settle(loader);
    await turnByHand(loader, 0, 60, 360);
    await settle(loader);
    expect(loader.stats().stage).toBe(1);
    expect(loader.stats().framesLoaded).toBeLessThan(120);
    await turnByHand(loader, 60, 40, 360);
    await settle(loader);
    expect(loader.stats().stage).toBe(2);
    // The 120 spread round the turn, plus the frames the visitor turned through (loaded as they came near).
    expect(loader.stats().framesLoaded).toBeGreaterThanOrEqual(120);
    expect(loader.stats().framesLoaded).toBeLessThan(120 + 110);
    await turnByHand(loader, 100, 270, 360);
    await settle(loader);
    expect(loader.stats().stage).toBe(3);
    expect(loader.stats().framesLoaded).toBe(360);
    // Every file asked for once.
    expect(new Set(requested).size).toBe(requested.length);
  });

  it("loads the first stage of a spin that turns by itself only once it has stayed on screen a moment", async () => {
    const loader = track(makeLoader(localFrames(360), { autoplay: true, dwellMs: 150 }));
    // Scrolled past: on screen for less than the dwell.
    loader.setVisible(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    loader.setVisible(false);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle(loader);
    expect(loader.stats().framesLoaded).toBeLessThanOrEqual(1);
    // Stays on screen.
    loader.setVisible(true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(36);
  });

  it("doesn't count turning by itself as the visitor turning it", async () => {
    const loader = track(makeLoader(localFrames(360), { autoplay: true }));
    loader.setVisible(true);
    loader.interact();
    for (let position = 0; position < 720; position += 3) loader.setPosition(position % 360, 1, false);
    await settle(loader);
    expect(loader.stats().turned).toBe(0);
    expect(loader.stats().stage).toBe(1);
  });

  it("asks a 72-frame spin for its 72 frames at the CDN width once it has been turned, each once", async () => {
    const loader = track(makeLoader(cdnFrames(72)));
    loader.setVisible(true);
    await turnByHand(loader, 0, 20, 72);
    await settle(loader);
    const stats = loader.stats();
    expect(stats.stages).toEqual([1, 36, 72]);
    expect(stats.framesLoaded).toBe(72);
    // A quick small copy of the first frame, then each frame at the size shown (640 wide on the ladder).
    expect(requested.filter((u) => u.includes("tr:w-640")).length).toBe(72);
    expect(requested.length).toBeLessThanOrEqual(73);
  });

  it("with Data Saver: nothing past the first frame without interest, and never more than 120 frames", async () => {
    dataSaver(true);
    try {
      const loader = track(makeLoader(localFrames(360), { autoplay: true }));
      loader.setVisible(true);
      await settle(loader);
      expect(loader.stats().framesLoaded).toBe(1);
      expect(loader.stats().saver).toBe(true);
      loader.showIntent();
      await settle(loader);
      expect(loader.stats().framesLoaded).toBe(36);
      await turnByHand(loader, 0, 400, 360);
      await settle(loader);
      expect(loader.stats().stage).toBe(2);
      // 120 spread round the turn, plus the few next to where it stopped (turning fast, no frames in between).
      expect(loader.stats().framesLoaded).toBeLessThanOrEqual(120 + 6);
    } finally {
      dataSaver(false);
    }
  });

  it("uses the server-rendered poster as the first frame instead of downloading it", async () => {
    const frames = localFrames(360);
    const poster = { complete: true, naturalWidth: 800, currentSrc: frames[0].full, src: frames[0].full, addEventListener: vi.fn() } as unknown as HTMLImageElement;
    const loader = track(makeLoader(frames, { poster }));
    await settle(loader);
    const stats = loader.stats();
    expect(stats.posterUsed).toBe(true);
    expect(stats.framesLoaded).toBe(1);
    expect(stats.decodedFrames).toBe(1);
    expect(requested).toEqual([]);
    expect(loader.frameFor(0)).not.toBeNull();
  });

  it("budgets the poster at its file's real size, so a tight memory budget doesn't loop decoding it", async () => {
    // A phone: the 800 px file shown 366 px wide, which naturalWidth reports (srcset density).
    Object.defineProperty(globalThis.navigator, "deviceMemory", { value: 1, configurable: true });
    try {
      const frames = localFrames(359);
      const poster = {
        complete: true,
        naturalWidth: 366,
        currentSrc: frames[8].full,
        src: frames[8].full,
        srcset: `${frames[8].thumb} 480w, ${frames[8].full} 800w`,
        addEventListener: vi.fn(),
      } as unknown as HTMLImageElement;
      const loader = track(new FrameLoader({ frames, width: 800, height: 800, quality: 82, startIndex: 8, autoplay: true, onReady: () => undefined, poster, dwellMs: 0 }));
      loader.setDisplayWidth(914);
      loader.setVisible(true);
      for (let p = 8; p < 200; p++) {
        loader.setPosition(p, 1);
        loader.frameFor(p);
        if (p % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 3));
      }
      await settle(loader);
      const stats = loader.stats();
      expect(stats.posterUsed).toBe(true);
      expect(stats.decodedBytes).toBeLessThanOrEqual(stats.budgetBytes + 800 * 800 * 4);
      // The poster stood in for frame 8's file: it wasn't downloaded again.
      expect(requested).not.toContain(frames[8].full);
    } finally {
      delete (globalThis.navigator as { deviceMemory?: number }).deviceMemory;
    }
  });

  it("reads the width of the file an <img> shows from its srcset, ImageKit commas and all", () => {
    const element = (currentSrc: string, srcset: string, naturalWidth = 300) => ({ currentSrc, src: currentSrc, srcset, naturalWidth }) as unknown as HTMLImageElement;
    const ik = "https://ik.imagekit.io/x/tr:w-480,q-82/spins/a.webp";
    const orig = "https://ik.imagekit.io/x/tr:orig-true/spins/a.webp";
    expect(shownFileWidth(element(ik, `https://ik.imagekit.io/x/tr:w-320,q-82/spins/a.webp 320w, ${ik} 480w, ${orig} 1080w`))).toBe(480);
    expect(shownFileWidth(element(orig, `${ik} 480w, ${orig} 1080w`))).toBe(1080);
    // No srcset, or not found in it: its own width.
    expect(shownFileWidth(element(orig, ""))).toBe(300);
  });

  it("waits for a poster still loading, then fetches the frame at the size shown if the poster is smaller", async () => {
    const frames = localFrames(36);
    const listeners: Record<string, () => void> = {};
    const poster = {
      complete: false,
      naturalWidth: 0,
      currentSrc: "",
      src: frames[0].thumb!,
      addEventListener: (type: string, listener: () => void) => (listeners[type] = listener),
    } as unknown as HTMLImageElement;
    const loader = track(makeLoader(frames, { poster, shown: 700 }));
    loader.setVisible(true);
    await settle(loader);
    expect(requested).toEqual([]);
    Object.assign(poster, { complete: true, naturalWidth: 480, currentSrc: frames[0].thumb });
    listeners.load();
    await settle(loader);
    // The 480 px preview is on screen; the 800 px frame follows (no quick copy: the poster was it).
    expect(requested).toEqual([frames[0].full]);
  });

  it("stops its requests when it goes out of sight", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
    await turnByHand(loader, 0, 3, 360);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(loader.stats().inFlight).toBeGreaterThan(0);
    loader.setVisible(false);
    await settle(loader);
    expect(loader.stats().aborted).toBeGreaterThan(0);
    const after = requested.length;
    await settle(loader);
    expect(requested.length).toBe(after);
  });

  it("keeps decoded frames within the memory budget", async () => {
    Object.defineProperty(globalThis.navigator, "deviceMemory", { value: 2, configurable: true });
    try {
      const loader = track(makeLoader(localFrames(360), { size: 2000 }));
      loader.setDisplayWidth(1200);
      loader.setVisible(true);
      await turnByHand(loader, 0, 365, 360);
      await settle(loader);
      const stats = loader.stats();
      expect(stats.budgetBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
      expect(stats.decodedBytes).toBeLessThanOrEqual(stats.budgetBytes);
      // All 360 downloaded, but far fewer kept decoded (1200 × 1200 × 4 bytes each).
      expect(stats.framesLoaded).toBe(360);
      expect(stats.decodedFrames).toBeLessThan(20);
      // Still something to draw for any frame.
      expect(loader.frameFor(250)).not.toBeNull();
    } finally {
      delete (globalThis.navigator as { deviceMemory?: number }).deviceMemory;
    }
  });

  it("says when a frame's file is gone (the spin was changed)", async () => {
    const onMissing = vi.fn();
    const frames = localFrames(36);
    missing.add(frames[0].thumb!);
    missing.add(frames[0].full);
    const loader = track(new FrameLoader({ frames, width: 800, height: 800, quality: 82, startIndex: 0, autoplay: false, onReady: () => undefined, onMissing }));
    loader.setDisplayWidth(600);
    await settle(loader);
    expect(onMissing).toHaveBeenCalledTimes(1);
  });
});
