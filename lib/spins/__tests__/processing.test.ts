import { describe, expect, it } from "vitest";
import {
  findForeground,
  frameDistance,
  horizontalShift,
  motionBox,
  sharpness,
  type GrayImage,
} from "../processing/analysis";
import { circularAverage, planFraming } from "../processing/framing";
import { detectRotation, findDuplicates, selectFrames, stepDistances, turnProgress } from "../processing/rotation";

const TAU = Math.PI * 2;

/** A distance like real frames have: grows with the square of a small turn, largest half way round. */
function angleDistance(angles: number[], { noise = 0.002, backSimilarity = 0 } = {}) {
  return (i: number, j: number) => {
    const delta = angles[j] - angles[i];
    const base = 0.5 * Math.sin(delta) ** 2 + 0.6 * Math.sin(delta / 2) ** 2 * (1 - backSimilarity);
    // Deterministic "sensor noise".
    const jitter = noise * (0.5 + 0.5 * Math.sin(i * 12.9898 + j * 78.233));
    return i === j ? 0 : base + jitter;
  };
}

describe("detectRotation", () => {
  it("finds the end of the first turn at a steady speed", () => {
    // 1.3 turns in 130 samples: one turn is 100 samples.
    const angles = Array.from({ length: 130 }, (_, i) => (i / 100) * TAU);
    const rotation = detectRotation(angles.length, angleDistance(angles));
    expect(rotation.status).toBe("full");
    // Skipping the very first sample is harmless: the turn is then measured from the next one.
    expect(rotation.start).toBeLessThanOrEqual(1);
    expect(rotation.end - rotation.start).toBeGreaterThan(99.5);
    expect(rotation.end - rotation.start).toBeLessThan(100.5);
  });

  it("skips a still beginning", () => {
    const angles = [...Array(20).fill(0), ...Array.from({ length: 110 }, (_, i) => ((i + 1) / 90) * TAU)];
    const rotation = detectRotation(angles.length, angleDistance(angles, { noise: 0.001 }));
    expect(rotation.status).toBe("full");
    expect(rotation.start).toBe(19);
    expect(rotation.end).toBeGreaterThan(108);
    expect(rotation.end).toBeLessThan(111);
  });

  it("says so when the product never comes back to where it started", () => {
    const angles = Array.from({ length: 100 }, (_, i) => (i / 140) * TAU);
    expect(detectRotation(angles.length, angleDistance(angles)).status).toBe("incomplete");
  });

  it("doesn't take a look-alike view half way round for the end of an unfinished turn", () => {
    // 0.6 of a turn; from the back the product looks almost like the front, but not quite.
    const angles = Array.from({ length: 120 }, (_, i) => (i / 200) * TAU);
    const rotation = detectRotation(angles.length, angleDistance(angles, { backSimilarity: 0.95 }));
    expect(rotation.status).toBe("incomplete");
  });

  it("isn't fooled by a product that looks alike from the front and the back", () => {
    const angles = Array.from({ length: 140 }, (_, i) => (i / 100) * TAU);
    const rotation = detectRotation(angles.length, angleDistance(angles, { backSimilarity: 0.8 }));
    expect(rotation.status).toBe("full");
    expect(Math.round(rotation.end - rotation.start)).toBe(100);
  });

  it("uses the first of several turns", () => {
    const angles = Array.from({ length: 260 }, (_, i) => (i / 100) * TAU);
    const rotation = detectRotation(angles.length, angleDistance(angles));
    expect(Math.round(rotation.end - rotation.start)).toBe(100);
    expect(rotation.turns).toBe(2);
  });

  it("calls a product that looks the same all round symmetric", () => {
    const distance = (i: number, j: number) => (i === j ? 0 : 0.01);
    expect(detectRotation(80, distance).status).toBe("symmetric");
  });
});

describe("selectFrames", () => {
  it("spreads frames evenly by angle when the turn speeds up and slows down", () => {
    // Slow for the first half of the turn's samples, fast for the second (and on a little past it).
    const angles: number[] = [];
    let angle = 0;
    for (let i = 0; i < 210; i++) {
      angles.push(angle);
      angle += (i < 100 ? 0.4 : 1.6) * (TAU / 200);
    }
    const distance = angleDistance(angles, { noise: 0 });
    const steps = stepDistances(angles.length, distance);
    const rotation = detectRotation(angles.length, distance, steps);
    expect(rotation.status).toBe("full");
    const progress = turnProgress(steps, rotation.start, rotation.end);
    const { indices } = selectFrames(progress, Array(210).fill(1), rotation.start, rotation.end, 24);
    expect(indices).toHaveLength(24);
    const gaps = indices.slice(1).map((index, k) => angles[index] - angles[indices[k]]);
    for (const gap of gaps) expect(gap).toBeGreaterThan((TAU / 24) * 0.6);
    for (const gap of gaps) expect(gap).toBeLessThan((TAU / 24) * 1.4);
  });

  it("prefers a sharp neighbour over a blurry frame on the ideal spot", () => {
    const progress = Array.from({ length: 100 }, (_, i) => i / 96);
    const sharp = Array(100).fill(10);
    sharp[24] = 1; // frame 1 of 4 would be sample 24
    const { indices, sharperPicked } = selectFrames(progress, sharp, 0, 96, 4);
    expect(indices[1]).not.toBe(24);
    expect(Math.abs(indices[1] - 24)).toBeLessThanOrEqual(3);
    expect(sharperPicked).toBeGreaterThanOrEqual(1);
  });
});

describe("findDuplicates", () => {
  it("drops a frame that repeats the one before (a pause), and a closing frame equal to the first", () => {
    const angles = Array.from({ length: 13 }, (_, i) => (i / 12) * TAU);
    angles[6] = angles[5]; // paused
    const distance = angleDistance(angles, { noise: 0 });
    const duplicates = findDuplicates(angles.map((_, i) => i), distance, true);
    expect([...duplicates].sort((a, b) => a - b)).toEqual([6, 12]);
  });
});

describe("planFraming", () => {
  const box = (x: number, y: number, w = 0.2, h = 0.4) => ({ x0: x, y0: y, x1: x + w, y1: y + h });

  it("crops every frame to one size around the product, following a drifting camera", () => {
    const boxes = Array.from({ length: 24 }, (_, i) => box(0.3 + 0.002 * i, 0.3 + (i % 2) * 0.01));
    const plan = planFraming({ boxes, sourceWidth: 1920, sourceHeight: 1080, shape: "auto" });
    expect(plan.centered).toBe(true);
    expect(plan.stabilized).toBe(true);
    expect(new Set(plan.crops.map((c) => `${c.w.toFixed(6)}x${c.h.toFixed(6)}`)).size).toBe(1);
    // The crop follows the vertical shake exactly.
    expect(plan.crops[1].y - plan.crops[0].y).toBeCloseTo(0.01, 3);
    // Every product box is inside its crop.
    boxes.forEach((b, i) => {
      const c = plan.crops[i];
      expect(b.x0).toBeGreaterThanOrEqual(c.x - 1e-9);
      expect(b.x1).toBeLessThanOrEqual(c.x + c.w + 1e-9);
      expect(b.y0).toBeGreaterThanOrEqual(c.y - 1e-9);
      expect(b.y1).toBeLessThanOrEqual(c.y + c.h + 1e-9);
    });
  });

  it("makes square frames when asked", () => {
    const boxes = Array.from({ length: 12 }, () => box(0.4, 0.2));
    const plan = planFraming({ boxes, sourceWidth: 1920, sourceHeight: 1080, shape: "square" });
    expect(plan.width).toBe(plan.height);
  });

  it("keeps the product's own resolution: the crop's size in source pixels, never scaled", () => {
    // A product 0.2 × 0.4 of a 1920 × 1080 frame: 384 × 432 px, plus 9% room on each side.
    const boxes = Array.from({ length: 12 }, () => box(0.4, 0.2));
    const plan = planFraming({ boxes, sourceWidth: 1920, sourceHeight: 1080, shape: "square" });
    const side = 432 + 2 * 0.09 * 432;
    expect(plan.width).toBe(Math.round(side));
    expect(plan.crops[0].w * 1920).toBeCloseTo(side, 6);
  });

  it("keeps the whole picture when the product wasn't found", () => {
    const plan = planFraming({ boxes: Array(12).fill(null), sourceWidth: 1920, sourceHeight: 1080, shape: "auto" });
    expect(plan.centered).toBe(false);
    expect(plan.crops[0]).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect([plan.width, plan.height]).toEqual([1920, 1080]);
  });

  it("averages round the loop", () => {
    expect(circularAverage([3, 0, 0, 0, 0, 3], 3)).toEqual([2, 1, 0, 0, 1, 2]);
  });
});

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

/** A white frame with a textured product (vertical stripes moved by `offset`) in a box. */
function productFrame(width: number, height: number, offset = 0, product = { x0: 60, y0: 20, x1: 100, y1: 80 }) {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = product.y0; y < product.y1; y++) {
    for (let x = product.x0; x < product.x1; x++) {
      // Not periodic, so a shift can't be mistaken for another one.
      const u = x - offset;
      const v = 90 + 45 * Math.sin(u / 2.3) + 35 * Math.sin((u * u) / 90) + 20 * Math.sin(y / 3);
      const p = (y * width + x) * 4;
      rgba[p] = v;
      rgba[p + 1] = v * 0.8;
      rgba[p + 2] = v * 0.6;
    }
  }
  return rgba;
}

function gray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
  return { width, height, data };
}

describe("pixel measurements", () => {
  it("finds a product on a plain backdrop", () => {
    const fg = findForeground(productFrame(160, 100), 160, 100);
    expect(fg.reliable).toBe(true);
    expect(fg.background).toEqual([255, 255, 255]);
    expect(fg.box!.x0).toBeCloseTo(60 / 160, 1);
    expect(fg.box!.x1).toBeCloseTo(100 / 160, 1);
    expect(fg.box!.y0).toBeCloseTo(20 / 100, 1);
    expect(fg.box!.y1).toBeCloseTo(80 / 100, 1);
  });

  it("doesn't trust a busy backdrop", () => {
    const rgba = new Uint8ClampedArray(160 * 100 * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 7919) % 251;
    expect(findForeground(rgba, 160, 100).reliable).toBe(false);
  });

  it("measures how far and which way the product's surface moved", () => {
    const a = gray(productFrame(160, 100, 0), 160, 100);
    const b = gray(productFrame(160, 100, 3), 160, 100);
    const box = { x0: 70 / 160, y0: 0.25, x1: 90 / 160, y1: 0.75 };
    const right = horizontalShift(a, b, box, 6);
    expect(right.shift).toBeCloseTo(3, 0);
    expect(horizontalShift(b, a, box, 6).shift).toBeCloseTo(-3, 0);
  });

  it("compares frames: identical ones are 0, moved ones further apart", () => {
    const a = gray(productFrame(160, 100, 0), 160, 100);
    const b = gray(productFrame(160, 100, 4), 160, 100);
    expect(frameDistance(a, a)).toBeCloseTo(0, 5);
    expect(frameDistance(a, b, { x0: 0.35, y0: 0.15, x1: 0.65, y1: 0.85 }, 0)).toBeGreaterThan(0.1);
  });

  it("scores a blurred frame lower", () => {
    const sharp = gray(productFrame(160, 100), 160, 100);
    const blurred = { ...sharp, data: new Uint8Array(sharp.data) };
    for (let y = 1; y < 99; y++) {
      for (let x = 1; x < 159; x++) {
        const i = y * 160 + x;
        blurred.data[i] = (sharp.data[i - 1] + sharp.data[i] + sharp.data[i + 1] + sharp.data[i - 160] + sharp.data[i + 160]) / 5;
      }
    }
    expect(sharpness(blurred)).toBeLessThan(sharpness(sharp) * 0.7);
  });

  it("finds where things change for a still camera", () => {
    const frames = [0, 2, 4, 6].map((offset) => gray(productFrame(160, 100, offset), 160, 100));
    const box = motionBox(frames)!;
    expect(box.x0).toBeGreaterThanOrEqual(0.35);
    expect(box.x1).toBeLessThanOrEqual(0.65);
  });
});
