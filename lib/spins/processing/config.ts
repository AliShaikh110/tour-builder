// The creator's three output settings, and the arithmetic behind them. Each setting is chosen on
// its own: the frame count doesn't change the size or the quality, resizing doesn't change the
// frame count or the quality, and the quality applies whether or not the frames are resized.
// Nothing here touches the browser, so it is all unit-tested.

export interface FrameCountOption {
  count: number;
  label: string;
  /** Degrees between neighbouring frames (nominal: the real gaps follow the measured turn). */
  degrees: number;
}

export const FRAME_COUNT_OPTIONS: readonly FrameCountOption[] = [
  { count: 36, label: "Basic", degrees: 10 },
  { count: 72, label: "Standard", degrees: 5 },
  { count: 120, label: "Smooth", degrees: 3 },
  { count: 180, label: "Premium", degrees: 2 },
  { count: 360, label: "Ultra Smooth", degrees: 1 },
];
export const FRAME_COUNTS = FRAME_COUNT_OPTIONS.map((o) => o.count);
export const DEFAULT_FRAME_COUNT = 72;
export const MAX_FRAME_COUNT = 360;

/** WebP quality, as most image tools number it (1-100). */
export const MIN_QUALITY = 10;
export const MAX_QUALITY = 100;
export const DEFAULT_QUALITY = 82;

/** Frames can't be resized below this (either side). */
export const MIN_RESIZE_SIDE = 100;

export type FrameShape = "auto" | "square" | "original";

export interface Size {
  width: number;
  height: number;
}

export interface OutputConfig {
  /** Frames wanted. A video gives fewer only when its turn has fewer different pictures. */
  frameCount: number;
  /** null: keep the frames' own resolution (the default). */
  resize: Size | null;
  /** 1-100. */
  quality: number;
  shape: FrameShape;
}

export function clampQuality(quality: number): number {
  if (!Number.isFinite(quality)) return DEFAULT_QUALITY;
  return Math.max(MIN_QUALITY, Math.min(MAX_QUALITY, Math.round(quality)));
}

// ---------------------------------------------------------------------------
// Resizing: the aspect ratio is always kept, and frames are never made bigger.
// ---------------------------------------------------------------------------

/** The height that keeps `native`'s shape at this width (and the other way round). */
export function heightForWidth(native: Size, width: number): number {
  return Math.max(1, Math.round((width * native.height) / native.width));
}

export function widthForHeight(native: Size, height: number): number {
  return Math.max(1, Math.round((height * native.width) / native.height));
}

/** The smallest width allowed: neither side below MIN_RESIZE_SIDE (or the native size, if smaller). */
export function minResizeWidth(native: Size): number {
  const byHeight = Math.ceil((Math.min(MIN_RESIZE_SIDE, native.height) * native.width) / native.height);
  return Math.min(native.width, Math.max(Math.min(MIN_RESIZE_SIDE, native.width), byHeight));
}

export type ResizeCheck = { ok: true; size: Size } | { ok: false; message: string };

/**
 * A resize to `width` × `height`, where one of them was typed and the other worked out from it.
 * The width decides (the height follows it), so rounding can never change the shape.
 */
export function checkResize(native: Size, width: number): ResizeCheck {
  if (!Number.isFinite(width) || width <= 0) return { ok: false, message: "Enter a size in pixels." };
  const w = Math.round(width);
  if (w > native.width) {
    return { ok: false, message: `Frames can't be made bigger than their own ${native.width} × ${native.height} px.` };
  }
  const min = minResizeWidth(native);
  if (w < min) return { ok: false, message: `Use at least ${min} × ${heightForWidth(native, min)} px.` };
  return { ok: true, size: { width: w, height: heightForWidth(native, w) } };
}

/** The frames' size with this config: the native size, or the resize (checked). */
export function outputSize(native: Size, resize: Size | null): Size {
  if (!resize) return native;
  const checked = checkResize(native, resize.width);
  return checked.ok ? checked.size : native;
}

/** A short text naming the settings, so the same video with the same settings can be recognised. */
export function configKey(config: OutputConfig): string {
  const size = config.resize ? `${config.resize.width}x${config.resize.height}` : "native";
  return `n${config.frameCount}-${size}-q${clampQuality(config.quality)}-${config.shape}`;
}

// ---------------------------------------------------------------------------
// Frame counts and picking frames
// ---------------------------------------------------------------------------

/** The frame counts a turn with this many different pictures can fill without repeating any. */
export function frameCountFits(count: number, distinctFrames: number): boolean {
  return count <= distinctFrames;
}

/** The frame count to start with: the default, or the largest option the turn can fill. */
export function suggestedFrameCount(distinctFrames: number): number {
  if (distinctFrames >= DEFAULT_FRAME_COUNT) return DEFAULT_FRAME_COUNT;
  const fits = FRAME_COUNTS.filter((n) => n <= distinctFrames);
  return fits.length ? fits[fits.length - 1] : Math.max(1, distinctFrames);
}

/** The number of the video frame on screen at `time` (a hair of slack, so 2.0 s at 30 fps is frame 60). */
export function frameAt(time: number, fps: number): number {
  return Math.floor(time * fps + 1e-6);
}

/**
 * Source video frames (by number) for `count` views spread evenly round the turn.
 *
 * `timeAt(p)` is the video time where the turn has reached the fraction p (0 ≤ p < 1). The turn
 * uses frames `first` to `last` (the frame where it is back at the start is not included). Every
 * view gets a different frame, in order: where two views would land on the same frame, the later
 * one moves on. If the turn has fewer frames than `count`, every one of them is used and the
 * result is shorter, never padded with repeats.
 */
export function pickVideoFrames(count: number, timeAt: (p: number) => number, fps: number, first: number, last: number): number[] {
  const available = Math.max(0, last - first + 1);
  const n = Math.min(Math.max(0, Math.floor(count)), available);
  if (!n) return [];
  if (n === available) return Array.from({ length: n }, (_, k) => first + k);
  const frames: number[] = [];
  for (let k = 0; k < n; k++) {
    const ideal = frameAt(timeAt(k / n), fps);
    frames.push(Math.max(first, Math.min(last, ideal)));
  }
  // Strictly increasing, with room left for the frames after each one.
  for (let k = 0; k < n; k++) {
    const low = k ? frames[k - 1] + 1 : first;
    const high = last - (n - 1 - k);
    frames[k] = Math.max(low, Math.min(high, frames[k]));
  }
  return frames;
}

/** `count` of `total` items spread evenly, starting with the first (for photos). */
export function evenIndices(total: number, count: number): number[] {
  const n = Math.min(total, Math.max(0, Math.floor(count)));
  if (n === total) return Array.from({ length: total }, (_, k) => k);
  return Array.from({ length: n }, (_, k) => Math.floor((k * total) / n));
}

/**
 * The video time where the turn reaches the fraction p, from the turn's progress at each analysed
 * sample (non-decreasing, 0 at the start and 1 at the end).
 */
export function timeAtProgress(progress: readonly number[], times: readonly number[], start: number, end: number): (p: number) => number {
  const last = Math.min(progress.length - 1, Math.ceil(end));
  return (p) => {
    if (p <= 0) return times[start];
    for (let i = start; i < last; i++) {
      const a = progress[i];
      const b = progress[i + 1];
      if (p >= a && p < b) return times[i] + ((times[i + 1] - times[i]) * (p - a)) / (b - a);
    }
    // Past the last whole sample: on towards the end of the turn.
    const endTime = times[Math.floor(end)] + (times[Math.min(times.length - 1, Math.floor(end) + 1)] - times[Math.floor(end)]) * (end - Math.floor(end));
    const a = progress[last];
    return a < 1 ? times[last] + ((endTime - times[last]) * (p - a)) / (1 - a) : times[last];
  };
}

/** The usual frame rates; a measured rate this close to one of them is taken to be it. */
const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240];

export function roundFps(measured: number): number {
  if (!Number.isFinite(measured) || measured <= 0) return 30;
  const nearest = COMMON_FPS.reduce((best, f) => (Math.abs(f - measured) < Math.abs(best - measured) ? f : best));
  return Math.abs(nearest - measured) / nearest < 0.03 ? nearest : Math.round(measured * 100) / 100;
}
