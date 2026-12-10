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

/** The network as the browser reports it (Chrome, Edge, Android): slow or data-saving connections load less. */
export function networkInfo(): { saveData: boolean; slow: boolean; effectiveType: string | null } {
  const connection = (globalThis.navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)?.connection;
  const effectiveType = connection?.effectiveType ?? null;
  return {
    saveData: Boolean(connection?.saveData),
    slow: effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g",
    effectiveType,
  };
}
