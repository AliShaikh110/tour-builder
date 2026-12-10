// Delivering frames at the size they are shown. ImageKit (the CDN the storage uses in production)
// makes resized copies on request and caches them at the edge, so one stored file serves every
// size: nothing extra is stored. Only a few widths are ever asked for, so the CDN's cache is
// shared between visitors. The stored file is the largest size: copies are never wider.
//
// Storage without such a CDN (the local driver) has one small stored preview per frame instead.

/** The widths copies are made at. */
export const WIDTH_LADDER = [160, 320, 480, 640, 800, 1080, 1440, 1920, 2560] as const;

/** An ImageKit address for the stored original (tr:orig-true), which can be resized on delivery. */
export function resizesOnDelivery(url: string): boolean {
  return url.includes("/tr:orig-true/");
}

/**
 * The width to ask for to show a frame `needed` pixels wide: the next step up the ladder, or
 * null for the stored file when that step would be (nearly) as wide as it.
 */
export function ladderWidth(needed: number, storedWidth: number): number | null {
  const step = WIDTH_LADDER.find((w) => w >= needed) ?? null;
  if (step === null || step >= storedWidth * 0.9) return null;
  return step;
}

/**
 * The address of a frame `width` pixels wide (null: the stored size). Copies are encoded at the
 * spin's own quality, so they look like the frames the creator made.
 */
export function variantUrl(url: string, width: number | null, quality: number): string {
  if (width === null || !resizesOnDelivery(url)) return url;
  return url.replace("/tr:orig-true/", `/tr:w-${width},q-${Math.round(quality)}/`);
}

/** A small copy of a frame for lists and grids: the stored preview, or a CDN copy. */
export function smallFrameUrl(full: string, preview: string | null | undefined, quality: number, width = 160): string {
  if (resizesOnDelivery(full)) return variantUrl(full, width, quality);
  return preview || full;
}

/**
 * The network as the browser reports it (Chrome, Edge, Android: Data Saver and the connection's
 * speed; browsers with `prefers-reduced-data`): slow or data-saving connections load less.
 */
export function networkInfo(): { saveData: boolean; slow: boolean; effectiveType: string | null } {
  const connection = (globalThis.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)?.connection;
  const effectiveType = connection?.effectiveType ?? null;
  const reducedData = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-data: reduce)").matches;
  return {
    saveData: Boolean(connection?.saveData) || reducedData,
    slow: effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g",
    effectiveType,
  };
}

/**
 * The start frame as an <img> the server can render before any script runs: the browser picks
 * the width it needs from `srcSet` (the CDN's ladder up to the stored size, or the stored preview
 * and file), at the width the frame is shown in a viewer that fills the window (an embed).
 */
export interface PosterSources {
  src: string;
  srcSet: string;
  sizes: string;
}

export function posterSources(frame: { full: string; thumb: string | null }, size: { width: number; height: number }, quality: number): PosterSources {
  const aspect = size.width > 0 && size.height > 0 ? size.width / size.height : 1;
  const sizes = `min(100vw, calc(100vh * ${Math.round(aspect * 10000) / 10000}))`;
  if (resizesOnDelivery(frame.full)) {
    const widths = WIDTH_LADDER.filter((w) => w < size.width * 0.9);
    const srcSet = [...widths.map((w) => `${variantUrl(frame.full, w, quality)} ${w}w`), `${frame.full} ${size.width}w`].join(", ");
    const src = widths.includes(480) ? variantUrl(frame.full, 480, quality) : frame.full;
    return { src, srcSet, sizes };
  }
  if (frame.thumb) {
    const thumbWidth = size.width >= size.height ? Math.min(size.width, 480) : Math.round((Math.min(size.height, 480) * size.width) / size.height);
    return { src: frame.thumb, srcSet: `${frame.thumb} ${thumbWidth}w, ${frame.full} ${size.width}w`, sizes };
  }
  return { src: frame.full, srcSet: `${frame.full} ${size.width}w`, sizes };
}
