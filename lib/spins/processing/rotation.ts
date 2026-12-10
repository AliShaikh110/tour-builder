import { median, quantile } from "./analysis";

// Finding one whole turn in a sequence of frames, and picking evenly spread frames from it.
// Everything works on `distance(i, j)`: how different frames i and j look (0 = the same).

export type Distance = (i: number, j: number) => number;

export interface Rotation {
  /**
   * full: the product comes back to where it started.
   * incomplete: it never does (less than one turn, or the video was cut short).
   * symmetric: it looks the same from every side, so the turn can't be confirmed.
   */
  status: "full" | "incomplete" | "symmetric";
  /** The sample where the turn starts (after a still beginning, if any). */
  start: number;
  /**
   * Where the product is back at the start, as a fractional sample position. Frames are taken
   * from [start, end): the frame at `end` would repeat the first one.
   */
  end: number;
  /** How many whole turns the video seems to show (1 when only one was found). */
  turns: number;
}

/** Movement between neighbouring samples. */
export function stepDistances(n: number, distance: Distance): number[] {
  const steps = [0];
  for (let i = 1; i < n; i++) steps.push(distance(i - 1, i));
  return steps;
}

/** True when nothing in the video moves enough to make a spin. */
export function isStill(steps: number[], fromStart: number[]): boolean {
  return quantile(steps.slice(1), 0.9) < 0.012 && Math.max(...fromStart) < 0.04;
}

/**
 * Finds the turn. `steps` are the distances between neighbouring samples (stepDistances).
 * The video may start and end with the product standing still, and may show more than one turn.
 */
/** How close (in steps between neighbouring samples) a later sample must come to the start view. */
const CLOSE_TO_START = 1.25;

export function detectRotation(n: number, distance: Distance, steps = stepDistances(n, distance)): Rotation {
  const moving = steps.slice(1);
  const typicalStep = median(moving);

  // Skip a still beginning (the camera running before the turn starts), but keep its last frame:
  // frames that still look like the first one. (Comparing neighbours instead would take a slow
  // start for a still one, as the distance grows with the square of the movement.)
  const stillLevel = Math.max(1e-4, 2 * quantile(moving, 0.1));
  let start = 0;
  while (start + 1 < n / 2 && distance(0, start + 1) < stillLevel) start++;

  const fromStart: number[] = [];
  for (let j = 0; j < n; j++) fromStart.push(j <= start ? 0 : distance(start, j));
  // Likewise a still ending: frames that look like the last one.
  let last = n - 1;
  while (last > start + 1 && distance(n - 1, last - 1) < stillLevel) last--;

  const peak = Math.max(...fromStart);
  if (peak < 0.06) return { status: "symmetric", start, end: last, turns: 1 };

  // It has to get away from the start before it can come back to it.
  let away = start + 1;
  while (away < n && fromStart[away] < 0.5 * peak) away++;

  const threshold = Math.min(0.5 * peak, Math.max(2 * typicalStep, 0.25 * peak));
  // Stretches below the threshold after getting away; the lowest point of each.
  const valleys: { index: number; value: number }[] = [];
  for (let j = away; j < n; j++) {
    if (fromStart[j] >= threshold) continue;
    let best = j;
    while (j + 1 < n && fromStart[j + 1] < threshold) {
      j++;
      if (fromStart[j] < fromStart[best]) best = j;
    }
    valleys.push({ index: best, value: fromStart[best] });
  }
  // A real return comes within about a step of the start view: the nearest sample is at most half
  // a step from it. A view that only looks alike (the back of a mug with its handle hidden, a
  // label that repeats) stays further off, however low it dips compared with the rest.
  const stepAround = (j: number) => {
    const around = [j > 0 ? distance(j - 1, j) : NaN, j + 1 < n ? distance(j, j + 1) : NaN].filter((d) => !Number.isNaN(d));
    return Math.max(typicalStep, around.reduce((sum, d) => sum + d, 0) / Math.max(1, around.length));
  };
  const near = valleys.filter((v) => v.value <= CLOSE_TO_START * stepAround(v.index));
  if (!near.length) return { status: "incomplete", start, end: last, turns: 0 };
  valleys.splice(0, valleys.length, ...near);

  // The first valley about as good as the best one. (A product that looks alike from the front
  // and the back dips half way round as well, but not as low as when it is really back.)
  const lowest = Math.min(...valleys.map((v) => v.value));
  const goodEnough = lowest + 0.35 * (threshold - lowest);
  const good = valleys.filter((v) => v.value <= goodEnough);
  const closing = good[0];

  // Between samples: the bottom of a parabola through the closing sample and its neighbours.
  let end = closing.index;
  if (closing.index + 1 < n) {
    const [l, c, r] = [fromStart[closing.index - 1], fromStart[closing.index], fromStart[closing.index + 1]];
    const denominator = l - 2 * c + r;
    if (denominator > 0) end += Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / denominator));
  }
  return { status: "full", start, end, turns: good.length };
}

/**
 * How far round the product is at each sample, from 0 at `start`. The distance between
 * neighbouring frames grows with the square of how far it turned, so its square root is used;
 * a fifth of the weight goes to time, which keeps a noisy measurement from taking over.
 */
export function turnProgress(steps: number[], start: number, end: number): number[] {
  const lastIndex = Math.min(steps.length - 1, Math.ceil(end));
  const inRange = steps.slice(start + 1, lastIndex + 1);
  // Inside the turn even the smallest steps are mostly movement; only a little is noise.
  const noise = 0.25 * Math.min(quantile(inRange, 0.05), 0.5 * median(inRange));
  const cap = 4 * median(inRange) + 1e-9;
  const motion = steps.map((d, i) => (i <= start || i > lastIndex ? 0 : Math.sqrt(Math.max(0, Math.min(cap, d) - noise))));
  const totalMotion = motion.reduce((sum, m) => sum + m, 0);
  const count = Math.max(1, lastIndex - start);

  const progress: number[] = new Array(steps.length).fill(0);
  for (let i = start + 1; i < steps.length; i++) {
    const step = i > lastIndex ? 0 : 0.8 * (totalMotion > 0 ? motion[i] / totalMotion : 1 / count) + 0.2 / count;
    progress[i] = progress[i - 1] + step;
  }
  // Scale so the (fractional) end is exactly one turn.
  const floor = Math.floor(end);
  const atEnd = floor + 1 < progress.length ? progress[floor] + (progress[floor + 1] - progress[floor]) * (end - floor) : progress[floor];
  return progress.map((p) => (atEnd > 0 ? p / atEnd : 0));
}

export interface Selection {
  /** Sample indices, in turn order. */
  indices: number[];
  /** Frames where a sharper sample next to the ideal one was used. */
  sharperPicked: number;
}

/**
 * Picks `count` samples evenly spread over the turn (by progress, not time), preferring a
 * sharper sample close to each ideal position over a blurry one right on it.
 */
export function selectFrames(progress: number[], sharpness: number[], start: number, end: number, count: number): Selection {
  const candidates: number[] = [];
  for (let i = start; i < Math.ceil(end) && i < progress.length; i++) if (progress[i] < 1 - 0.25 / count) candidates.push(i);
  const typicalSharpness = median(candidates.map((i) => sharpness[i])) || 1;
  const indices: number[] = [];
  let sharperPicked = 0;
  let previous = -1;
  for (let k = 0; k < count; k++) {
    const target = k / count;
    let nearest = -1;
    let best = -1;
    let bestScore = -Infinity;
    for (const i of candidates) {
      if (i <= previous) continue;
      const offset = Math.abs(progress[i] - target) * count;
      if (nearest < 0 || offset < Math.abs(progress[nearest] - target) * count) nearest = i;
      if (offset > 0.4) continue;
      const score = Math.min(2, sharpness[i] / typicalSharpness) - 2.5 * offset;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    const chosen = best >= 0 ? best : nearest;
    if (chosen < 0) break;
    if (chosen !== nearest) sharperPicked++;
    indices.push(chosen);
    previous = chosen;
  }
  return { indices, sharperPicked };
}

/**
 * Positions (in `indices`) of frames that look the same as the frame before them: a pause in
 * the turn, or the same photo twice. With `loop`, the last frame is also compared with the first.
 */
export function findDuplicates(indices: number[], distance: Distance, loop: boolean, keepAtLeast = 8): Set<number> {
  const gaps: number[] = [];
  for (let k = 1; k < indices.length; k++) gaps.push(distance(indices[k - 1], indices[k]));
  if (loop && indices.length > 2) gaps.push(distance(indices[indices.length - 1], indices[0]));
  const limit = Math.max(0.004, 0.15 * median(gaps));
  const duplicates = new Set<number>();
  for (let k = 1; k < indices.length; k++) {
    if (indices.length - duplicates.size <= keepAtLeast) break;
    if (gaps[k - 1] < limit) duplicates.add(k);
  }
  if (loop && indices.length > 2 && indices.length - duplicates.size > keepAtLeast && gaps[gaps.length - 1] < limit) {
    duplicates.add(indices.length - 1);
  }
  return duplicates;
}

/** Positions of frames much softer than the others. */
export function findBlurry(sharpness: number[]): Set<number> {
  const typical = median(sharpness);
  const blurry = new Set<number>();
  sharpness.forEach((s, k) => {
    if (s < 0.45 * typical) blurry.add(k);
  });
  return blurry;
}
