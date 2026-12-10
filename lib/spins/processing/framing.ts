import { boxHeight, boxWidth, median, type Box } from "./analysis";
import type { FrameShape } from "./config";

// Centring and steadying the product: one crop for the whole turn, moved a little per frame to
// cancel camera shake and drift. All in normalized coordinates (0..1 of the source frame).
//
// The frames keep the resolution the product has in the source: the crop's own size in source
// pixels. Making them smaller is the creator's choice (see config.ts), never done here.

export type { FrameShape };

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FramingPlan {
  /** The product was found and the frames are cropped around it. */
  centered: boolean;
  /** Frames are moved to cancel shake or drift. */
  stabilized: boolean;
  /** One crop per frame, in normalized source coordinates (it may reach past the edges). */
  crops: Crop[];
  /** The crop's size in source pixels: the frames' native resolution. */
  width: number;
  height: number;
  /** The product is small in the frame, so the frames are less sharp than they could be. */
  smallProduct: boolean;
  /** The largest correction made for camera movement (fraction of the source frame). */
  shift: number;
}

export interface FramingInput {
  /** The product's box in each frame (turn order), or null where it wasn't found reliably. */
  boxes: (Box | null)[];
  sourceWidth: number;
  sourceHeight: number;
  shape: FrameShape;
}

/** Average over a window centred on each item, wrapping round (the frames form a loop). */
export function circularAverage(values: number[], window: number): number[] {
  const n = values.length;
  const half = Math.floor(Math.min(window, n) / 2);
  return values.map((_, i) => {
    let sum = 0;
    for (let k = -half; k <= half; k++) sum += values[(i + k + n * 4) % n];
    return sum / (2 * half + 1);
  });
}

function wholeFrame(input: FramingInput): FramingPlan {
  return {
    centered: false,
    stabilized: false,
    crops: input.boxes.map(() => ({ x: 0, y: 0, w: 1, h: 1 })),
    width: Math.max(1, Math.round(input.sourceWidth)),
    height: Math.max(1, Math.round(input.sourceHeight)),
    smallProduct: false,
    shift: 0,
  };
}

/** The crop at a point between two frames' crops (0: the first, 1: the second). */
export function interpolateCrop(a: Crop, b: Crop, t: number): Crop {
  const mix = (x: number, y: number) => x + (y - x) * t;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), w: mix(a.w, b.w), h: mix(a.h, b.h) };
}

export function planFraming(input: FramingInput): FramingPlan {
  const { boxes, sourceWidth: sw, sourceHeight: sh } = input;
  const found = boxes.filter((b): b is Box => b !== null);
  if (input.shape === "original" || boxes.length < 3 || found.length < boxes.length * 0.6) return wholeFrame(input);

  // Frames where the product wasn't found borrow the typical box.
  const typical: Box = {
    x0: median(found.map((b) => b.x0)),
    y0: median(found.map((b) => b.y0)),
    x1: median(found.map((b) => b.x1)),
    y1: median(found.map((b) => b.y1)),
  };
  const all = boxes.map((b) => b ?? typical);

  // Steadying. Up and down: the product's height doesn't change as it turns, so its vertical
  // centre should stay put. Sideways: its outline does change as it turns, so only slow drift
  // is cancelled (an average over half a turn evens out the outline's own back-and-forth).
  const cx = all.map((b) => (b.x0 + b.x1) / 2);
  const cy = all.map((b) => (b.y0 + b.y1) / 2);
  const midX = median(cx);
  const midY = median(cy);
  const limit = 0.1;
  const clamp = (v: number) => Math.max(-limit, Math.min(limit, v));
  const dx = circularAverage(cx.map((c) => c - midX), Math.max(3, Math.round(all.length / 2))).map(clamp);
  const dy = cy.map((c) => clamp(c - midY));

  // The area the steadied product covers over the whole turn. Boxes much bigger than usual (a
  // hand reaching in) are left out.
  const typicalArea = median(all.map((b) => boxWidth(b) * boxHeight(b)));
  let ux0 = 1;
  let uy0 = 1;
  let ux1 = 0;
  let uy1 = 0;
  all.forEach((b, i) => {
    if (boxWidth(b) * boxHeight(b) > typicalArea * 2.2) return;
    ux0 = Math.min(ux0, b.x0 - dx[i]);
    uy0 = Math.min(uy0, b.y0 - dy[i]);
    ux1 = Math.max(ux1, b.x1 - dx[i]);
    uy1 = Math.max(uy1, b.y1 - dy[i]);
  });
  if (ux1 <= ux0 || uy1 <= uy0) return wholeFrame(input);

  // Some room around the product, then the frame shape (in pixels, as the source isn't square).
  const padding = 0.09 * Math.max((ux1 - ux0) * sw, (uy1 - uy0) * sh);
  let wPx = (ux1 - ux0) * sw + 2 * padding;
  let hPx = (uy1 - uy0) * sh + 2 * padding;
  const aspect = input.shape === "square" ? 1 : Math.max(3 / 4, Math.min(16 / 9, wPx / hPx));
  if (wPx / hPx < aspect) wPx = hPx * aspect;
  else hPx = wPx / aspect;

  // Never crop in so far that frames would be blown up more than twice.
  const minLong = Math.min(Math.max(sw, sh), 360);
  if (Math.max(wPx, hPx) < minLong) {
    const grow = minLong / Math.max(wPx, hPx);
    wPx *= grow;
    hPx *= grow;
  }

  const w = wPx / sw;
  const h = hPx / sh;
  const centerX = (ux0 + ux1) / 2;
  const centerY = (uy0 + uy1) / 2;
  const crops = all.map((_, i) => ({ x: centerX - w / 2 + dx[i], y: centerY - h / 2 + dy[i], w, h }));

  const longest = Math.max(wPx, hPx);
  const shift = Math.max(...dx.map(Math.abs), ...dy.map(Math.abs));
  return {
    centered: true,
    stabilized: shift > 0.004,
    crops,
    width: Math.max(1, Math.round(wPx)),
    height: Math.max(1, Math.round(hPx)),
    smallProduct: longest < 600,
    shift,
  };
}
