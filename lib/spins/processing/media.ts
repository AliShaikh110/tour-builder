import type { Crop } from "./framing";

// Browser-only helpers: reading videos and photos, drawing frames and saving them as images.

/** A problem with what was uploaded, explained for the person who uploaded it. */
export class SpinInputError extends Error {
  code: string;
  tips: string[];

  constructor(code: string, message: string, tips: string[] = []) {
    super(message);
    this.code = code;
    this.tips = tips;
  }
}

export class ProcessingCancelled extends Error {
  constructor() {
    super("Processing was cancelled.");
  }
}

export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ProcessingCancelled();
}

/** Lets the page repaint (progress bars) between heavy steps. */
export function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

type Canvas2D = { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D };

/** A 2D canvas of this size; `readable` ones are tuned for reading pixels back. */
export function makeCanvas(width: number, height: number, readable = false): Canvas2D {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d", { willReadFrequently: readable, alpha: false }) as Canvas2D["ctx"] | null;
  if (!ctx) throw new SpinInputError("no-canvas", "Your browser can't process images here. Try a recent Chrome, Edge, Firefox or Safari.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { canvas, ctx };
}

/** Width and height with the longest side at most `longest`. */
export function fitSize(width: number, height: number, longest: number): { width: number; height: number } {
  const scale = Math.min(1, longest / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Draws `source` scaled into the canvas and returns its pixels. */
export function readPixels(source: CanvasImageSource, target: Canvas2D): ImageData {
  const { canvas, ctx } = target;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Draws the part of `source` inside `crop` (normalized; it may reach past the edges) over the
 * whole canvas. What lies outside the source is filled with the backdrop colour.
 */
export function drawCrop(source: CanvasImageSource, sourceWidth: number, sourceHeight: number, crop: Crop, target: Canvas2D, fill: string): void {
  const { canvas, ctx } = target;
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const cx = crop.x * sourceWidth;
  const cy = crop.y * sourceHeight;
  const cw = crop.w * sourceWidth;
  const ch = crop.h * sourceHeight;
  const sx0 = Math.max(0, cx);
  const sy0 = Math.max(0, cy);
  const sx1 = Math.min(sourceWidth, cx + cw);
  const sy1 = Math.min(sourceHeight, cy + ch);
  if (sx1 <= sx0 || sy1 <= sy0) return;
  const scaleX = canvas.width / cw;
  const scaleY = canvas.height / ch;
  ctx.drawImage(source, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - cx) * scaleX, (sy0 - cy) * scaleY, (sx1 - sx0) * scaleX, (sy1 - sy0) * scaleY);
}

async function canvasBlob(canvas: HTMLCanvasElement | OffscreenCanvas, type: string, quality: number): Promise<Blob | null> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality }).catch(() => null);
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** WebP where the browser can make it (much smaller), JPEG otherwise. */
export async function encodeImage(canvas: HTMLCanvasElement | OffscreenCanvas, quality: number): Promise<Blob> {
  const webp = await canvasBlob(canvas, "image/webp", quality);
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await canvasBlob(canvas, "image/jpeg", Math.min(0.95, quality + 0.03));
  if (!jpeg) throw new SpinInputError("encode", "Your browser couldn't save the frames as images. Try again, or use another browser.");
  return jpeg;
}

// ---------------------------------------------------------------------------
// Videos
// ---------------------------------------------------------------------------

const VIDEO_TIPS = [
  "Use an MP4 video (H.264), the most widely readable kind.",
  "iPhone videos in HEVC can be unreadable in some browsers: set Camera → Formats → Most Compatible, or try Safari or Chrome.",
];

function waitFor(target: HTMLVideoElement, event: string, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      cleanup();
      resolve();
    };
    const failed = () => {
      cleanup();
      reject(new SpinInputError("unsupported", "We couldn't read this video.", VIDEO_TIPS));
    };
    const aborted = () => {
      cleanup();
      reject(new ProcessingCancelled());
    };
    const timer = setTimeout(failed, ms);
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      target.removeEventListener("error", failed);
      signal?.removeEventListener("abort", aborted);
    };
    target.addEventListener(event, done, { once: true });
    target.addEventListener("error", failed, { once: true });
    signal?.addEventListener("abort", aborted, { once: true });
  });
}

export interface OpenVideo {
  video: HTMLVideoElement;
  duration: number;
  width: number;
  height: number;
  close: () => void;
}

/** Opens a video file for reading frames. Fails with a clear message if the browser can't decode it. */
export async function openVideo(file: File, signal?: AbortSignal): Promise<OpenVideo> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const close = () => {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    const loaded = waitFor(video, "loadeddata", 20_000, signal);
    video.src = url;
    await loaded;
    if (!video.videoWidth || !video.videoHeight) throw new SpinInputError("unsupported", "We couldn't read the picture in this video.", VIDEO_TIPS);

    let duration = video.duration;
    // Some recordings don't say how long they are until the end has been reached.
    if (!Number.isFinite(duration)) {
      const seeked = waitFor(video, "seeked", 10_000, signal);
      video.currentTime = 1e7;
      await seeked;
      duration = video.duration;
    }
    if (!Number.isFinite(duration) || duration <= 0) throw new SpinInputError("unsupported", "We couldn't tell how long this video is.", VIDEO_TIPS);

    // Safari only paints frames after the video has played once.
    try {
      await video.play();
      video.pause();
    } catch {
      // Not needed (or not allowed) elsewhere.
    }
    return { video, duration, width: video.videoWidth, height: video.videoHeight, close };
  } catch (error) {
    close();
    throw error;
  }
}

/** Moves the video to `time` (seconds) and waits until that frame can be drawn. */
export async function seekVideo(video: HTMLVideoElement, time: number, signal?: AbortSignal): Promise<void> {
  checkCancelled(signal);
  const target = Math.max(0, Math.min(time, video.duration - 0.001));
  if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2) return;
  const seeked = waitFor(video, "seeked", 10_000, signal);
  video.currentTime = target;
  await seeked;
}

/** Shows frame number `frame` of a video with this frame rate (its middle, so rounding can't pick a neighbour). */
export function seekFrame(video: HTMLVideoElement, frame: number, fps: number, signal?: AbortSignal): Promise<void> {
  return seekVideo(video, (frame + 0.5) / fps, signal);
}

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * The video's frame rate, measured by playing a moment of it (muted) and noting when each new
 * frame shows. Browsers don't say it otherwise. `measured: false` when it couldn't be measured
 * (30 is assumed then). A screen slower than the video shows only some frames, so this can come
 * out low, never high: at worst fewer frames are said to be available than there are.
 */
export async function measureFps(video: HTMLVideoElement, signal?: AbortSignal): Promise<{ fps: number; measured: boolean }> {
  const v = video as FrameCallbackVideo;
  if (!v.requestVideoFrameCallback || !v.cancelVideoFrameCallback) return { fps: 30, measured: false };
  checkCancelled(signal);
  const times: number[] = [];
  await new Promise<void>((resolve) => {
    let handle = 0;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      v.cancelVideoFrameCallback!(handle);
      video.pause();
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 1500);
    signal?.addEventListener("abort", finish, { once: true });
    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      times.push(metadata.mediaTime);
      if (times.length >= 30) finish();
      else handle = v.requestVideoFrameCallback!(onFrame);
    };
    handle = v.requestVideoFrameCallback!(onFrame);
    video.currentTime = Math.min(0.2, video.duration / 4);
    video.play().catch(finish);
  });
  checkCancelled(signal);
  const deltas: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const d = times[i] - times[i - 1];
    if (d > 1 / 500 && d < 0.5) deltas.push(d);
  }
  if (deltas.length < 5) return { fps: 30, measured: false };
  // The shortest gap that happens often: a frame now and then skipped doesn't count.
  deltas.sort((a, b) => a - b);
  const typical = deltas[Math.floor(deltas.length * 0.25)];
  return { fps: 1 / typical, measured: true };
}

/**
 * A fingerprint of the source files: the same video (or the same photos) gives the same one, so
 * a spin already made from it can be found. Made from each file's size and its first and last
 * megabyte (reading a whole video would take long). null where the browser can't hash.
 */
export async function fingerprintFiles(files: File[]): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const chunk = files.length > 1 ? 64 * 1024 : 1024 * 1024;
  const parts: BlobPart[] = [];
  for (const file of files) {
    parts.push(`${file.size}:`, file.slice(0, chunk));
    if (file.size > chunk) parts.push(file.slice(Math.max(chunk, file.size - chunk)));
  }
  try {
    const digest = await crypto.subtle.digest("SHA-256", await new Blob(parts).arrayBuffer());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

export const IMAGE_ACCEPT = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
export const VIDEO_ACCEPT = "video/*,.mp4,.mov,.m4v,.webm";

export function isImageFile(file: File): boolean {
  return /^image\/(jpeg|png|webp)$/.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|ogv)$/i.test(file.name);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Photos in shooting order: by name, with numbers compared as numbers (IMG_2 before IMG_10). */
export function sortPhotos(files: File[]): File[] {
  return [...files].sort((a, b) => collator.compare(a.name, b.name) || a.lastModified - b.lastModified);
}

/** Decodes a photo, upright (as its EXIF orientation says). */
export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new SpinInputError("unreadable-image", "One of the photos couldn't be read.");
  }
}
