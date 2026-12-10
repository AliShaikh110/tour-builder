import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evenlySpread, FrameLoader, stageSizes, type LoaderFrame } from "../frame-loader";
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

function makeLoader(frames: LoaderFrame[], { autoplay = false, size = 800 } = {}) {
  const loader = new FrameLoader({ frames, width: size, height: size, quality: 82, startIndex: 0, autoplay, onReady: () => undefined });
  loader.setDisplayWidth(600);
  return loader;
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

  it("gives a visitor who never turns it 36 of 360 frames, spread round the turn", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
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

  it("loads the rest once the visitor turns it, each file once, frames ahead of the turn first", async () => {
    const loader = track(makeLoader(localFrames(360)));
    loader.setVisible(true);
    await settle(loader);
    const before = requested.length;
    loader.interact();
    loader.setPosition(105, 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The frame on screen and the ones just ahead of the turn come before the rest.
    const next = requested.slice(before, before + 6).map((u) => Number(/\/(\d+)(-p)?\.webp$/.exec(u)![1]));
    // 105 isn't in the first spread (every 10th frame), so it comes first, then the frames after it.
    expect(next.slice(0, 4)).toEqual([105, 106, 107, 108]);
    await settle(loader);
    expect(loader.stats().framesLoaded).toBe(360);
    expect(new Set(requested).size).toBe(requested.length);
  });

  it("asks a 72-frame spin for no more than its 72 frames", async () => {
    const loader = track(makeLoader(cdnFrames(72)));
    loader.setVisible(true);
    loader.interact();
    await settle(loader);
    const stats = loader.stats();
    expect(stats.stages).toEqual([1, 36, 72]);
    expect(stats.framesLoaded).toBe(72);
    // A quick small copy of the first frame, then each frame at the size shown (640 wide on the ladder).
    expect(requested.filter((u) => u.includes("tr:w-640")).length).toBe(72);
    expect(requested.length).toBeLessThanOrEqual(73);
  });

  it("keeps decoded frames within the memory budget", async () => {
    Object.defineProperty(globalThis.navigator, "deviceMemory", { value: 2, configurable: true });
    try {
      const loader = track(makeLoader(localFrames(360), { size: 2000 }));
      loader.setDisplayWidth(1200);
      loader.setVisible(true);
      loader.interact();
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
