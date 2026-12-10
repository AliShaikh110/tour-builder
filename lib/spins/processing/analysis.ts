// Pixel-level measurements for turning a video (or photos) into a product spin. Everything here
// is plain arithmetic on small copies of the frames, so it runs anywhere and can be tested.

/** A rectangle in normalized coordinates: 0..1 across and down the frame. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A small single-channel copy of a frame (luma, 0..255). */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export type Rgb = [number, number, number];

export const FULL_BOX: Box = { x0: 0, y0: 0, x1: 1, y1: 1 };

export function boxWidth(box: Box): number {
  return box.x1 - box.x0;
}

export function boxHeight(box: Box): number {
  return box.y1 - box.y0;
}

/** The box grown by `amount` (a fraction of its size) on every side, kept inside the frame. */
export function growBox(box: Box, amount: number): Box {
  const dx = boxWidth(box) * amount;
  const dy = boxHeight(box) * amount;
  return {
    x0: Math.max(0, box.x0 - dx),
    y0: Math.max(0, box.y0 - dy),
    x1: Math.min(1, box.x1 + dx),
    y1: Math.min(1, box.y1 + dy),
  };
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The value below which `fraction` (0..1) of the values lie. */
export function quantile(values: readonly number[], fraction: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = Math.min(sorted.length - 1, Math.max(0, fraction * (sorted.length - 1)));
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/** Luma (Rec. 601) of RGBA pixels. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    data[i] = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
  }
  return { width, height, data };
}

/** Halves the image (2×2 averages). */
export function halve(image: GrayImage): GrayImage {
  const width = Math.max(1, image.width >> 1);
  const height = Math.max(1, image.height >> 1);
  const data = new Uint8Array(width * height);
  const src = image.data;
  const w = image.width;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 2 * y * w + 2 * x;
      const right = 2 * x + 1 < w ? 1 : 0;
      const down = 2 * y + 1 < image.height ? w : 0;
      data[y * width + x] = (src[i] + src[i + right] + src[i + down] + src[i + down + right]) >> 2;
    }
  }
  return { width, height, data };
}

export function meanLuma(image: GrayImage): number {
  let sum = 0;
  for (const value of image.data) sum += value;
  return image.data.length ? sum / image.data.length : 0;
}

/** Pixel bounds of a normalized box, at least 3 pixels each way, inside the image. */
function pixelBounds(image: GrayImage, box: Box, margin = 0) {
  const x0 = Math.max(margin, Math.floor(box.x0 * image.width));
  const y0 = Math.max(margin, Math.floor(box.y0 * image.height));
  const x1 = Math.min(image.width - margin, Math.ceil(box.x1 * image.width));
  const y1 = Math.min(image.height - margin, Math.ceil(box.y1 * image.height));
  if (x1 - x0 < 3 || y1 - y0 < 3) return { x0: margin, y0: margin, x1: image.width - margin, y1: image.height - margin };
  return { x0, y0, x1, y1 };
}

/**
 * How sharp the image is inside `box`: the variance of its Laplacian. Higher is sharper. Only
 * comparable between frames of the same video (it also depends on how much texture there is).
 */
export function sharpness(image: GrayImage, box: Box = FULL_BOX): number {
  const { x0, y0, x1, y1 } = pixelBounds(image, box, 1);
  const { data, width } = image;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * width + x;
      const lap = data[i - 1] + data[i + 1] + data[i - width] + data[i + width] - 4 * data[i];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (!n) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/**
 * Normalized cross-correlation of `a` and `b` inside `box`, with `b` moved by (dx, dy) pixels.
 * 1 is identical (up to brightness and contrast), 0 unrelated.
 */
function correlation(a: GrayImage, b: GrayImage, bounds: ReturnType<typeof pixelBounds>, dx: number, dy: number): number {
  const x0 = Math.max(bounds.x0, -dx);
  const y0 = Math.max(bounds.y0, -dy);
  const x1 = Math.min(bounds.x1, b.width - dx);
  const y1 = Math.min(bounds.y1, b.height - dy);
  if (x1 - x0 < 2 || y1 - y0 < 2) return 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  let n = 0;
  const ad = a.data;
  const bd = b.data;
  for (let y = y0; y < y1; y++) {
    let ia = y * a.width + x0;
    let ib = (y + dy) * b.width + x0 + dx;
    for (let x = x0; x < x1; x++, ia++, ib++) {
      const va = ad[ia];
      const vb = bd[ib];
      sa += va;
      sb += vb;
      saa += va * va;
      sbb += vb * vb;
      sab += va * vb;
      n++;
    }
  }
  const varA = n * saa - sa * sa;
  const varB = n * sbb - sb * sb;
  // Flat areas: the same if both are flat at a similar level.
  if (varA < n * n * 1 || varB < n * n * 1) {
    if (varA < n * n * 1 && varB < n * n * 1) return Math.abs(sa - sb) / n < 6 ? 1 : 0;
    return 0;
  }
  return (n * sab - sa * sb) / Math.sqrt(varA * varB);
}

/**
 * How different two frames look inside `box`: 0 (the same) to about 1, allowing for a camera
 * that moved by up to `maxShift` pixels and for changes in brightness.
 */
export function frameDistance(a: GrayImage, b: GrayImage, box: Box = FULL_BOX, maxShift = 2): number {
  const bounds = pixelBounds(a, box);
  let best = -1;
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      const c = correlation(a, b, bounds, dx, dy);
      if (c > best) best = c;
    }
  }
  return Math.max(0, 1 - best);
}

/**
 * How far the content inside `box` moved sideways from `a` to `b`, in pixels (positive: to the
 * right), with how sure that is (0..1: how much better the best shift matches than no shift).
 */
export function horizontalShift(a: GrayImage, b: GrayImage, box: Box, maxShift: number): { shift: number; confidence: number } {
  const bounds = pixelBounds(a, box);
  const scores: number[] = [];
  for (let dx = -maxShift; dx <= maxShift; dx++) {
    // b(x + dx) ≈ a(x) means the content moved by +dx.
    scores.push(correlation(a, b, bounds, dx, 0));
  }
  let bestIndex = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bestIndex]) bestIndex = i;
  let shift = bestIndex - maxShift;
  // Sub-pixel: the top of a parabola through the best score and its neighbours.
  if (bestIndex > 0 && bestIndex < scores.length - 1) {
    const [l, c, r] = [scores[bestIndex - 1], scores[bestIndex], scores[bestIndex + 1]];
    const denominator = l - 2 * c + r;
    if (denominator < 0) shift += Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / denominator));
  }
  const atZero = scores[maxShift];
  const confidence = Math.max(0, Math.min(1, (scores[bestIndex] - atZero) * 20));
  return { shift, confidence };
}

/** Where the product is in a frame, found by how much it differs from the backdrop. */
export interface Foreground {
  /** null when nothing stands out from the backdrop. */
  box: Box | null;
  /** The share of the frame the product covers. */
  coverage: number;
  /** The backdrop's colour, from the frame's edges. */
  background: Rgb;
  /** False when the backdrop is too busy (or the product too big) for the box to be trusted. */
  reliable: boolean;
}

function channelMedian(values: Uint8Array | number[], count: number): number {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < count; i++) histogram[values[i]]++;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += histogram[v];
    if (seen * 2 >= count) return v;
  }
  return 255;
}

/**
 * Finds the product against a plain backdrop. The backdrop's colour is the median colour of the
 * frame's border; pixels clearly different from it (after removing specks) are the product.
 */
export function findForeground(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Foreground {
  const ring = Math.max(2, Math.round(Math.min(width, height) * 0.04));
  const border: number[] = [];
  for (let y = 0; y < height; y++) {
    const edgeRow = y < ring || y >= height - ring;
    for (let x = 0; x < width; x++) {
      if (edgeRow || x < ring || x >= width - ring) border.push(y * width + x);
    }
  }
  const r = new Uint8Array(border.length);
  const g = new Uint8Array(border.length);
  const b = new Uint8Array(border.length);
  border.forEach((i, k) => {
    r[k] = rgba[i * 4];
    g[k] = rgba[i * 4 + 1];
    b[k] = rgba[i * 4 + 2];
  });
  const background: Rgb = [channelMedian(r, r.length), channelMedian(g, g.length), channelMedian(b, b.length)];
  const deviations = border.map((_, k) =>
    Math.max(Math.abs(r[k] - background[0]), Math.abs(g[k] - background[1]), Math.abs(b[k] - background[2])),
  );
  // Up to ~40% of the border may be product or clutter; the rest shows how even the backdrop is.
  const spread = quantile(deviations, 0.6);
  const threshold = Math.min(90, Math.max(26, spread * 2.5 + 20));

  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const d = Math.max(
      Math.abs(rgba[p] - background[0]),
      Math.abs(rgba[p + 1] - background[1]),
      Math.abs(rgba[p + 2] - background[2]),
    );
    if (d > threshold) mask[i] = 1;
  }

  // Drop specks: keep pixels with most of their 3×3 neighbourhood in the mask.
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      const around =
        mask[i - width - 1] + mask[i - width] + mask[i - width + 1] + mask[i - 1] + mask[i + 1] + mask[i + width - 1] + mask[i + width] + mask[i + width + 1];
      if (around >= 5) {
        xs.push(x);
        ys.push(y);
      }
    }
  }

  const coverage = xs.length / (width * height);
  if (coverage < 0.002) return { box: null, coverage, background, reliable: false };
  const box: Box = {
    x0: quantile(xs, 0.004) / width,
    y0: quantile(ys, 0.004) / height,
    x1: (quantile(xs, 0.996) + 1) / width,
    y1: (quantile(ys, 0.996) + 1) / height,
  };
  const area = boxWidth(box) * boxHeight(box);
  const reliable = spread < 30 && coverage < 0.8 && area < 0.92;
  return { box, coverage, background, reliable };
}

/**
 * Where the picture changes over the frames: a product turning in front of a still camera, on a
 * backdrop too busy for findForeground. null when (nearly) everything changes, as when the
 * camera itself moves.
 */
export function motionBox(images: GrayImage[]): Box | null {
  if (images.length < 3) return null;
  const { width, height } = images[0];
  const size = width * height;
  const sum = new Float64Array(size);
  const sumSq = new Float64Array(size);
  for (const image of images) {
    if (image.width !== width || image.height !== height) return null;
    for (let i = 0; i < size; i++) {
      const v = image.data[i];
      sum[i] += v;
      sumSq[i] += v * v;
    }
  }
  const n = images.length;
  const spread = new Float64Array(size);
  for (let i = 0; i < size; i++) spread[i] = Math.sqrt(Math.max(0, sumSq[i] / n - (sum[i] / n) ** 2));
  const threshold = Math.max(10, quantile(Array.from(spread), 0.97) * 0.35);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (spread[y * width + x] > threshold) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < size * 0.002) return null;
  const box: Box = {
    x0: quantile(xs, 0.01) / width,
    y0: quantile(ys, 0.01) / height,
    x1: (quantile(xs, 0.99) + 1) / width,
    y1: (quantile(ys, 0.99) + 1) / height,
  };
  return boxWidth(box) * boxHeight(box) > 0.85 ? null : box;
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
}
