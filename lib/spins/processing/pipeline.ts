import type { SpinSource } from "../types";
import {
  boxWidth,
  findForeground,
  frameDistance,
  FULL_BOX,
  growBox,
  horizontalShift,
  median,
  meanLuma,
  motionBox,
  quantile,
  sharpness,
  toGray,
  toHex,
  type Box,
  type Foreground,
  type GrayImage,
  type Rgb,
} from "./analysis";
import {
  clampQuality,
  configKey,
  evenIndices,
  frameAt,
  MAX_FRAME_COUNT,
  outputSize,
  pickVideoFrames,
  roundFps,
  timeAtProgress,
  type FrameShape,
  type OutputConfig,
  type Size,
} from "./config";
import { interpolateCrop, planFraming, type Crop, type FramingPlan } from "./framing";
import {
  checkCancelled,
  decodeImage,
  drawCrop,
  encodeImage,
  fingerprintFiles,
  fitSize,
  isImageFile,
  makeCanvas,
  measureFps,
  nextTick,
  openVideo,
  readPixels,
  seekFrame,
  seekVideo,
  sortPhotos,
  SpinInputError,
} from "./media";
import { detectRotation, findBlurry, findDuplicates, selectFrames, stepDistances, turnProgress, type Distance } from "./rotation";

// Turning a product video (or photos) into the frames of a spin, in two steps:
//
//   1. analyze (the source check): read the media, find the turn, measure how many different
//      pictures it holds, and note anything that may spoil the spin. Media that can't make a
//      spin fail here with a clear SpinInputError (a blocking error); anything else is a finding
//      (a warning or a note) and the creator decides.
//   2. render, with the creator's settings (frame count, optional resize, WebP quality): each
//      frame is read from the original video once, cropped and resized in the same drawing step,
//      and encoded once. No intermediate files, no compressing twice, nothing sent to a server
//      until the finished frames are uploaded (as they are made).
//
// Between the two, estimate() makes a few sample frames with the chosen settings to tell how
// big the output will be.

export const MIN_PHOTOS = 8;
export const MAX_PHOTOS = MAX_FRAME_COUNT;
const MAX_VIDEO_SECONDS = 180;
const MIN_VIDEO_SECONDS = 1.5;
/** Longest side of the small previews stored where the CDN can't resize on delivery. */
export const PREVIEW_SIZE = 480;
/** Longest side of the copies used for measuring sharpness and finding the product, and for comparing frames. */
const SHARPNESS_SIZE = 480;
const ANALYSIS_SIZE = 160;
/** Where round the turn the estimate's sample frames are taken. */
const ESTIMATE_POINTS = [0.125, 0.375, 0.625, 0.875];

export type Stage = "read" | "analyze" | "turn" | "render";

export interface Progress {
  stage: Stage;
  /** 0..1 within the stage. */
  fraction: number;
  /** A preview of the frame just made (render stage), as an object URL owned by the caller. */
  preview?: string;
  /** Frames made so far (render stage). */
  done?: number;
}

export interface AnalyzeOptions {
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}

/** Something the source check found that doesn't stop a spin being made. */
export interface Finding {
  level: "warning" | "info";
  code: string;
  message: string;
}

/** Something the person should confirm before the frames are made. */
export interface Confirmation {
  title: string;
  message: string;
}

export interface Estimate {
  configKey: string;
  frameCount: number;
  width: number;
  height: number;
  quality: number;
  /** Average size of one frame, from the sample frames. */
  perFrameBytes: number;
  /** Average size of one stored preview (0 when none are stored). */
  perPreviewBytes: number;
  /** All the frames (and previews): what storage will hold, not what a visitor downloads. */
  totalBytes: number;
  samples: number;
  encoding: "webp" | "jpeg";
}

export interface RenderedFrame {
  full: Blob;
  /** A small preview, only made when asked for (storage that can't resize on delivery). */
  thumb: Blob | null;
  blurry: boolean;
}

export interface RenderOptions {
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
  /** Takes each frame as soon as it is made (to upload it). The next frame waits for it. */
  onFrame: (index: number, frame: RenderedFrame) => Promise<void>;
  /** Make small previews too. */
  previews: boolean;
}

export interface RenderResult {
  frameCount: number;
  width: number;
  height: number;
  /** Bytes of every image made (previews included). */
  outputBytes: number;
  /** What the frames were made from, with the settings and the results, for the spin's record. */
  report: SpinSource;
}

export interface SpinPlan {
  kind: "video" | "images";
  fileName: string;
  /** The source's own size in pixels. */
  sourceWidth: number;
  sourceHeight: number;
  durationSec: number | null;
  /** Frames per second (videos); `fpsMeasured` false when it was assumed. */
  fps: number | null;
  fpsMeasured: boolean;
  /** Bytes of the files chosen. */
  sourceBytes: number;
  /** Whether a whole turn was found (detected), taken for one (assumed: photos, or a symmetric product), or not. */
  rotation: "detected" | "assumed" | "incomplete";
  /** Seconds of video the turn takes. */
  turnSeconds: number | null;
  /** How long the check took. */
  analysisMs: number;
  /** Photos given (photos). */
  fileCount: number;
  /**
   * Different pictures the turn holds: the most frames possible without repeating one. For
   * photos, the photos kept.
   */
  distinctFrames: number;
  findings: Finding[];
  confirm: Confirmation | null;
  /** Same video or photos → same fingerprint (null if the browser can't make one). */
  fingerprint: string | null;
  /** The frames' native size with this framing: what they get unless resized. */
  nativeSize: (shape: FrameShape) => Size;
  /** Makes a few sample frames with these settings and works out the output size. */
  estimate: (config: OutputConfig, previews: boolean, signal?: AbortSignal) => Promise<Estimate>;
  /** Makes the frames (step 2). */
  render: (config: OutputConfig, options: RenderOptions) => Promise<RenderResult>;
  /** Frees the video, photos and samples. Call when done. */
  close: () => void;
}

interface Sample {
  /** Seconds into the video, or the photo's index. */
  time: number;
  gray: GrayImage;
  sharpness: number;
  fg: Foreground;
  luma: number;
}

/** Measures one frame. The product is found in the bigger copy, for a steadier crop. */
function measure(source: CanvasImageSource, big: ReturnType<typeof makeCanvas>, small: ReturnType<typeof makeCanvas>, time: number): Sample {
  const bigPixels = readPixels(source, big);
  const smallPixels = readPixels(big.canvas, small);
  const fg = findForeground(bigPixels.data, bigPixels.width, bigPixels.height);
  const gray = toGray(smallPixels.data, smallPixels.width, smallPixels.height);
  const bigGray = toGray(bigPixels.data, bigPixels.width, bigPixels.height);
  return {
    time,
    gray,
    sharpness: sharpness(bigGray, fg.reliable && fg.box ? growBox(fg.box, 0.05) : FULL_BOX),
    fg,
    luma: meanLuma(gray),
  };
}

/** The area to compare frames in: where the product is, if it can be found. */
function productRegion(samples: Sample[]): { region: Box; boxes: (Box | null)[]; fromMotion: boolean } {
  const reliable = samples.filter((s) => s.fg.reliable && s.fg.box);
  if (reliable.length >= samples.length * 0.6) {
    const boxes = reliable.map((s) => s.fg.box!);
    const union: Box = {
      x0: Math.min(...boxes.map((b) => b.x0)),
      y0: Math.min(...boxes.map((b) => b.y0)),
      x1: Math.max(...boxes.map((b) => b.x1)),
      y1: Math.max(...boxes.map((b) => b.y1)),
    };
    return { region: growBox(union, 0.08), boxes: samples.map((s) => (s.fg.reliable ? s.fg.box : null)), fromMotion: false };
  }
  // A busy backdrop: where the picture changes is the product turning (with a still camera).
  const moving = motionBox(samples.map((s) => s.gray));
  if (moving) return { region: growBox(moving, 0.05), boxes: samples.map(() => moving), fromMotion: true };
  return { region: FULL_BOX, boxes: samples.map(() => null), fromMotion: false };
}

function memoDistance(samples: Sample[], region: Box): Distance {
  const cache = new Map<number, number>();
  return (i, j) => {
    if (i === j) return 0;
    const key = Math.min(i, j) * 100_000 + Math.max(i, j);
    let d = cache.get(key);
    if (d === undefined) {
      // At 160 px: at half that, labels and handles blur away and look-alike views pass for the same.
      d = frameDistance(samples[i].gray, samples[j].gray, region, 3);
      cache.set(key, d);
    }
    return d;
  };
}

/**
 * Whether the front of the product moves left as the turn goes on. Viewers turn forward when
 * dragged to the right, so the frames are reversed in that case and dragging follows the finger.
 */
function movesLeft(samples: Sample[], turn: number[], region: Box): boolean {
  // About 36 views round the turn: enough movement between them to measure.
  const order = evenIndices(turn.length, Math.min(36, turn.length)).map((k) => turn[k]);
  const width = samples[0].gray.width;
  const center: Box = {
    x0: region.x0 + boxWidth(region) * 0.25,
    x1: region.x1 - boxWidth(region) * 0.25,
    y0: region.y0,
    y1: region.y1,
  };
  const radius = (boxWidth(region) * width) / 2;
  const expected = radius * Math.sin((2 * Math.PI) / Math.max(order.length, 8));
  const maxShift = Math.max(3, Math.min(20, Math.ceil(expected * 1.6) + 2));
  let vote = 0;
  let weight = 0;
  for (let k = 1; k < order.length; k++) {
    const { shift, confidence } = horizontalShift(samples[order[k - 1]].gray, samples[order[k]].gray, center, maxShift);
    vote += Math.sign(shift) * Math.min(Math.abs(shift), maxShift) * confidence;
    weight += Math.abs(shift) * confidence;
  }
  return weight > 0 && vote / weight < -0.3;
}

/** The backdrop colour, for filling where the crop reaches past the picture. */
function backdropColor(samples: Sample[]): Rgb {
  const reliable = samples.filter((s) => s.fg.reliable);
  const from = reliable.length ? reliable : samples;
  return [0, 1, 2].map((c) => median(from.map((s) => s.fg.background[c]))) as Rgb;
}

/** One frame to make: where in the source it comes from, and how it's cropped. */
interface Target {
  /** Frame number in the video, or photo index. */
  source: number;
  /** For sorting reads into the fastest order (video time, or photo index). */
  time: number;
  crop: Crop;
  blurry: boolean;
}

/** What render and estimate need from a video or a set of photos. */
interface Source {
  kind: SpinPlan["kind"];
  samples: Sample[];
  /** Sample indices of the turn, in time order. */
  turn: number[];
  boxes: (Box | null)[];
  fill: string;
  reversed: boolean;
  /** Sample indices much softer than the rest. */
  blurry: Set<number>;
  sourceWidth: number;
  sourceHeight: number;
  /** The frames for `count` views, in viewing order, cropped with `framing` (whose crops follow `turn`). */
  targets: (count: number, framing: FramingPlan) => { targets: Target[]; sharperPicked: number };
  /** A frame for the estimate, at this point round the turn (0..1). */
  sampleAt: (p: number, framing: FramingPlan) => { source: number; crop: Crop };
  /** Draws source frame `source` (video frame or photo). */
  draw: (source: number, signal: AbortSignal | undefined, paint: (image: CanvasImageSource, width: number, height: number) => void) => Promise<void>;
  /** A copy of source frame `source` kept for estimates (closed by the plan). */
  snapshot: (source: number, signal?: AbortSignal) => Promise<ImageBitmap>;
  close: () => void;
}

/** Runs one task at a time: estimates and rendering share one video element. */
function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

function encodingOf(blob: Blob): "webp" | "jpeg" {
  return blob.type === "image/webp" ? "webp" : "jpeg";
}

/** A tiny grey copy of a frame, for spotting neighbours that look the same. */
function signature(canvas: HTMLCanvasElement | OffscreenCanvas, tiny: ReturnType<typeof makeCanvas>): GrayImage {
  const pixels = readPixels(canvas, tiny);
  return toGray(pixels.data, pixels.width, pixels.height);
}

/** Builds the plan both kinds of source share once they have been measured. */
function makePlan(
  source: Source,
  info: Omit<SpinPlan, "nativeSize" | "estimate" | "render" | "close" | "findings" | "confirm"> & {
    findings: Finding[];
    confirm: Confirmation | null;
    report: SpinSource;
    fromMotion: boolean;
    analysisMs: number;
  },
): SpinPlan {
  const exclusive = serial();
  const framings = new Map<FrameShape, FramingPlan>();
  const framingFor = (shape: FrameShape) => {
    let framing = framings.get(shape);
    if (!framing) {
      framing = planFraming({
        boxes: source.turn.map((i) => source.boxes[i]),
        sourceWidth: source.sourceWidth,
        sourceHeight: source.sourceHeight,
        shape,
      });
      framings.set(shape, framing);
    }
    return framing;
  };
  const snapshots = new Map<number, Promise<ImageBitmap>>();
  const estimates = new Map<string, Estimate>();
  let closed = false;

  const nativeSize = (shape: FrameShape): Size => {
    const framing = framingFor(shape);
    return { width: framing.width, height: framing.height };
  };

  /** Draws `crop` of `image` at the output size, and saves it (and a preview) at the quality chosen. */
  async function encodeFrame(
    image: CanvasImageSource,
    width: number,
    height: number,
    crop: Crop,
    out: ReturnType<typeof makeCanvas>,
    preview: ReturnType<typeof makeCanvas> | null,
    quality: number,
  ): Promise<{ full: Blob; thumb: Blob | null }> {
    // Cropping and resizing in one drawing step, straight from the decoded source.
    drawCrop(image, width, height, crop, out, source.fill);
    if (preview) preview.ctx.drawImage(out.canvas, 0, 0, preview.canvas.width, preview.canvas.height);
    const [full, thumb] = await Promise.all([
      encodeImage(out.canvas, quality / 100),
      preview ? encodeImage(preview.canvas, quality / 100) : Promise.resolve(null),
    ]);
    return { full, thumb };
  }

  /** A preview canvas, when previews are wanted and the frames are big enough to need one. */
  function previewCanvas(size: Size, previews: boolean) {
    if (!previews || Math.max(size.width, size.height) <= PREVIEW_SIZE * 1.25) return null;
    const small = fitSize(size.width, size.height, PREVIEW_SIZE);
    return makeCanvas(small.width, small.height);
  }

  return {
    kind: info.kind,
    fileName: info.fileName,
    sourceWidth: info.sourceWidth,
    sourceHeight: info.sourceHeight,
    durationSec: info.durationSec,
    fps: info.fps,
    fpsMeasured: info.fpsMeasured,
    sourceBytes: info.sourceBytes,
    rotation: info.rotation,
    turnSeconds: info.turnSeconds,
    analysisMs: info.analysisMs,
    fileCount: info.fileCount,
    distinctFrames: info.distinctFrames,
    findings: info.findings,
    confirm: info.confirm,
    fingerprint: info.fingerprint,
    nativeSize,

    estimate(config, previews, signal) {
      const key = `${configKey(config)}:${previews}`;
      const cached = estimates.get(key);
      if (cached) return Promise.resolve(cached);
      return exclusive(async () => {
        checkCancelled(signal);
        const framing = framingFor(config.shape);
        const size = outputSize(nativeSize(config.shape), config.resize);
        const quality = clampQuality(config.quality);
        const out = makeCanvas(size.width, size.height);
        const preview = previewCanvas(size, previews);
        const fulls: number[] = [];
        const thumbs: number[] = [];
        let encoding: Estimate["encoding"] = "webp";
        for (const p of ESTIMATE_POINTS) {
          checkCancelled(signal);
          const { source: index, crop } = source.sampleAt(p, framing);
          let snapshot = snapshots.get(index);
          if (!snapshot) {
            snapshot = source.snapshot(index, signal);
            snapshots.set(index, snapshot);
            snapshot.catch(() => snapshots.delete(index));
          }
          const image = await snapshot;
          const { full, thumb } = await encodeFrame(image, image.width, image.height, crop, out, preview, quality);
          fulls.push(full.size);
          if (thumb) thumbs.push(thumb.size);
          encoding = encodingOf(full);
          await nextTick();
        }
        checkCancelled(signal);
        const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
        const frameCount = source.targets(config.frameCount, framing).targets.length;
        const perFrameBytes = average(fulls);
        const perPreviewBytes = average(thumbs);
        const estimate: Estimate = {
          configKey: configKey(config),
          frameCount,
          width: size.width,
          height: size.height,
          quality,
          perFrameBytes,
          perPreviewBytes,
          totalBytes: Math.round((perFrameBytes + perPreviewBytes) * frameCount),
          samples: fulls.length,
          encoding,
        };
        estimates.set(key, estimate);
        return estimate;
      });
    },

    render(config, { signal, onProgress, onFrame, previews }) {
      return exclusive(async () => {
        const started = performance.now();
        const framing = framingFor(config.shape);
        const native = nativeSize(config.shape);
        const size = outputSize(native, config.resize);
        const quality = clampQuality(config.quality);
        const { targets, sharperPicked } = source.targets(config.frameCount, framing);
        const out = makeCanvas(size.width, size.height);
        const preview = previewCanvas(size, previews);
        const tinySize = fitSize(size.width, size.height, 48);
        const tiny = makeCanvas(tinySize.width, tinySize.height, true);
        const signatures: GrayImage[] = new Array(targets.length);
        let outputBytes = 0;
        let encoding: "webp" | "jpeg" = "webp";
        let lastPreview = 0;

        // Read in source order (a video reads forwards fastest); viewing order is kept by index.
        const sequence = targets.map((_, k) => k).sort((a, b) => targets[a].time - targets[b].time);
        onProgress?.({ stage: "render", fraction: 0, done: 0 });
        for (const [done, k] of sequence.entries()) {
          checkCancelled(signal);
          const target = targets[k];
          let encoded: Promise<{ full: Blob; thumb: Blob | null }> | null = null;
          await source.draw(target.source, signal, (image, width, height) => {
            // While the source frame is on hand: crop, resize and encode it, once.
            encoded = encodeFrame(image, width, height, target.crop, out, preview, quality);
          });
          const { full, thumb } = await encoded!;
          signatures[k] = signature(out.canvas, tiny);
          encoding = encodingOf(full);
          outputBytes += full.size + (thumb?.size ?? 0);
          await onFrame(k, { full, thumb, blurry: target.blurry });
          const now = performance.now();
          const last = done === sequence.length - 1;
          const showPreview = last || now - lastPreview > 160;
          if (showPreview) lastPreview = now;
          onProgress?.({
            stage: "render",
            fraction: (done + 1) / sequence.length,
            done: done + 1,
            preview: showPreview ? URL.createObjectURL(thumb ?? full) : undefined,
          });
        }

        // Neighbours (in viewing order) that look the same: the source repeated a picture.
        const steps: number[] = [];
        for (let k = 1; k < targets.length; k++) steps.push(frameDistance(signatures[k - 1], signatures[k], FULL_BOX, 0));
        const typicalStep = median(steps);
        const repeated = steps.filter((d) => d < 0.08 * typicalStep).length;
        const findings = [...info.findings];
        if (targets.length > 8 && repeated > Math.max(1, targets.length * 0.02)) {
          findings.push({
            level: "warning",
            code: "repeated-frames",
            message: `${repeated} frames look the same as the one before them: the turn may pause, or the source repeats pictures. A fewer-frame option would avoid it.`,
          });
        }
        const blurryFrames = targets.filter((t) => t.blurry).length;
        if (blurryFrames > targets.length * 0.15) {
          findings.push({
            level: "warning",
            code: "blurry",
            message: `${blurryFrames} frames are softer than the rest. More light, or a slower turn, gives sharper frames.`,
          });
        }
        const processingMs = Math.round(info.analysisMs + performance.now() - started);
        const report: SpinSource = {
          ...info.report,
          blurryFrames,
          sharperPicked,
          centered: framing.centered,
          stabilized: framing.stabilized && !info.fromMotion,
          config: { frameCount: config.frameCount, resize: config.resize ? size : null, quality, shape: config.shape },
          configKey: configKey(config),
          nativeWidth: native.width,
          nativeHeight: native.height,
          outputBytes,
          processingMs,
          encoding,
          findings: findings.slice(0, 30),
          warnings: findings.filter((f) => f.level === "warning").map((f) => f.message).slice(0, 20),
          processedAt: new Date().toISOString(),
        };
        return { frameCount: targets.length, width: size.width, height: size.height, outputBytes, report };
      });
    },

    close() {
      if (closed) return;
      closed = true;
      for (const snapshot of snapshots.values()) snapshot.then((bitmap) => bitmap.close(), () => undefined);
      snapshots.clear();
      source.close();
    },
  };
}

/** Findings shared by videos and photos once the turn and the framing are known. */
function commonFindings(samples: Sample[], turn: number[], framing: FramingPlan, fromMotion: boolean, sourceWidth: number, sourceHeight: number): Finding[] {
  const findings: Finding[] = [];
  if (!framing.centered) {
    findings.push({
      level: "info",
      code: "busy-backdrop",
      message: "The backdrop is busy, so the framing is kept as recorded. A plain backdrop lets us centre and steady the product.",
    });
  } else if (framing.shift > 0.04 && !fromMotion) {
    findings.push({
      level: "warning",
      code: "unsteady",
      message: "The camera moved during the turn. It has been steadied, but a tripod or a fixed phone gives cleaner frames.",
    });
  }
  if (framing.smallProduct) {
    findings.push({ level: "warning", code: "small-product", message: "The product is small in the picture. Filming closer gives sharper frames." });
  }
  if (Math.min(sourceWidth, sourceHeight) < 480) {
    findings.push({
      level: "warning",
      code: "low-resolution",
      message: `The source is only ${sourceWidth} × ${sourceHeight} px, so frames may look soft on large screens and when zoomed.`,
    });
  }
  if (median(turn.map((i) => samples[i].luma)) < 40) {
    findings.push({ level: "warning", code: "dark", message: "The picture is quite dark. More light gives cleaner frames." });
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Videos
// ---------------------------------------------------------------------------

const NO_MOTION_TIPS = [
  "Turn the product on a turntable (or by hand), or walk slowly all the way round it.",
  "Keep the whole product in the picture for the full turn.",
];

/**
 * Whether the video shows every picture twice (a 30 fps recording saved as 60 fps): then one of
 * each two neighbouring frames is a copy. Looked at in a few places of the turn.
 */
async function repeatsFrames(
  video: HTMLVideoElement,
  fps: number,
  from: number,
  to: number,
  canvas: ReturnType<typeof makeCanvas>,
  signal?: AbortSignal,
): Promise<boolean> {
  let pattern = 0;
  const places = 6;
  for (let p = 0; p < places; p++) {
    const frame = Math.floor((from + ((to - from) * (p + 0.5)) / places) * fps);
    const grays: GrayImage[] = [];
    for (let k = 0; k < 3; k++) {
      await seekFrame(video, frame + k, fps, signal);
      const pixels = readPixels(video, canvas);
      grays.push(toGray(pixels.data, pixels.width, pixels.height));
    }
    const a = frameDistance(grays[0], grays[1], FULL_BOX, 0);
    const b = frameDistance(grays[1], grays[2], FULL_BOX, 0);
    if (Math.max(a, b) > 1e-4 && Math.min(a, b) < 0.12 * Math.max(a, b)) pattern++;
  }
  return pattern >= 4;
}

/** Step 1 for a video. */
export async function analyzeVideo(file: File, { signal, onProgress }: AnalyzeOptions = {}): Promise<SpinPlan> {
  const started = performance.now();
  onProgress?.({ stage: "read", fraction: 0 });
  const fingerprint = fingerprintFiles([file]);
  const opened = await openVideo(file, signal);
  try {
    const { duration, width, height, video } = opened;
    if (duration < MIN_VIDEO_SECONDS) {
      throw new SpinInputError("too-short", "This video is too short to show a whole turn.", [
        "One slow, steady turn usually takes 5 to 20 seconds.",
      ]);
    }
    if (duration > MAX_VIDEO_SECONDS) {
      throw new SpinInputError("too-long", "This video is longer than 3 minutes.", ["Trim it to the part where the product makes one turn."]);
    }
    const measuredFps = await measureFps(video, signal);
    const fps = roundFps(measuredFps.fps);

    // Enough samples to find the turn and choose sharp frames from, but not more than the video has.
    const count = Math.round(Math.min(duration * fps, Math.max(130, Math.min(240, duration * 12))));
    const step = (duration - 0.05) / (count - 1);
    const bigSize = fitSize(width, height, SHARPNESS_SIZE);
    const smallSize = fitSize(width, height, ANALYSIS_SIZE);
    const big = makeCanvas(bigSize.width, bigSize.height, true);
    const small = makeCanvas(smallSize.width, smallSize.height, true);

    onProgress?.({ stage: "analyze", fraction: 0 });
    const samples: Sample[] = [];
    for (let i = 0; i < count; i++) {
      const time = i * step;
      await seekVideo(video, time, signal);
      samples.push(measure(video, big, small, time));
      if (i % 4 === 0) {
        onProgress?.({ stage: "analyze", fraction: (i + 1) / count });
        await nextTick();
      }
    }

    if (median(samples.map((s) => s.luma)) < 12) {
      throw new SpinInputError("too-dark", "This video is too dark to see the product.", ["Film in good, even light."]);
    }

    onProgress?.({ stage: "turn", fraction: 0 });
    await nextTick();
    const { region, boxes, fromMotion } = productRegion(samples);
    const distance = memoDistance(samples, region);
    const steps = stepDistances(samples.length, distance);
    const rotation = detectRotation(samples.length, distance, steps);
    if (quantile(steps.slice(1), 0.9) < 0.008 && rotation.status !== "full") {
      throw new SpinInputError("no-motion", "The product doesn't seem to turn in this video.", NO_MOTION_TIPS);
    }
    checkCancelled(signal);

    const findings: Finding[] = [];
    let confirm: Confirmation | null = null;
    if (rotation.status === "incomplete") {
      confirm = {
        title: "This video may not show a whole turn",
        message:
          "We couldn't find the point where the product is back at the side it started from, so the spin may jump from the last frame to the first. Use it anyway, or choose a video that shows one complete turn.",
      };
      findings.push({ level: "warning", code: "incomplete", message: "The video may not show a whole turn, so the last and first frames may not join up." });
    } else if (rotation.status === "symmetric") {
      findings.push({ level: "info", code: "symmetric", message: "The product looks much the same from every side, so the whole video was taken as one turn." });
    } else if (rotation.turns > 1) {
      findings.push({ level: "info", code: "several-turns", message: `The video shows about ${rotation.turns} turns; the first one is used.` });
    }

    const progress = turnProgress(steps, rotation.start, rotation.end);
    const times = samples.map((s) => s.time);
    const timeAt = timeAtProgress(progress, times, rotation.start, rotation.end);
    const startTime = times[rotation.start];
    const endTime = timeAt(1 - 1e-9);
    const turnSeconds = Math.max(0, endTime - startTime);

    // How many different pictures the turn holds: its frames, less any repeated ones and pauses.
    const repeated = await repeatsFrames(video, fps, startTime, endTime, small, signal);
    const pictureRate = repeated ? fps / 2 : fps;
    const firstFrame = frameAt(startTime, pictureRate);
    const lastFrame = Math.max(firstFrame, frameAt(endTime, pictureRate) - 1);
    const inTurn = steps.slice(rotation.start + 1, Math.min(steps.length, Math.ceil(rotation.end) + 1));
    const movingShare = inTurn.length ? inTurn.filter((d) => d > 0.2 * median(inTurn)).length / inTurn.length : 1;
    const turnFrames = lastFrame - firstFrame + 1;
    const distinctFrames = Math.max(1, Math.floor(turnFrames * Math.min(1, movingShare + 0.02)));
    if (distinctFrames < MIN_PHOTOS) {
      throw new SpinInputError("no-motion", "We couldn't find enough different views of the product in this video.", NO_MOTION_TIPS);
    }
    if (repeated) {
      findings.push({
        level: "warning",
        code: "repeated-source-frames",
        message: `The video repeats every picture (it was probably converted to ${Math.round(fps)} fps), so it holds about ${distinctFrames} different frames.`,
      });
    }
    if (movingShare < 0.85) {
      findings.push({ level: "warning", code: "pauses", message: "The turn stops for a moment. Frames are spread by how far the product turned, but a steady turn gives the smoothest spin." });
    }
    if (turnSeconds < 2.5) {
      findings.push({
        level: "warning",
        code: "fast-turn",
        message: `The product turns in ${turnSeconds.toFixed(1)} s, so frames may be blurred by the motion. A turn of 8 to 20 seconds gives sharper frames.`,
      });
    }
    // Speed: how much of the turn each eighth of its time covers.
    const progressAt = (t: number) => {
      for (let i = rotation.start; i + 1 < samples.length; i++) {
        if (times[i + 1] >= t) return progress[i] + ((progress[i + 1] - progress[i]) * (t - times[i])) / (times[i + 1] - times[i]);
      }
      return 1;
    };
    const windows = 8;
    const speeds: number[] = [];
    for (let w = 0; w < windows; w++) {
      speeds.push(progressAt(startTime + (turnSeconds * (w + 1)) / windows) - progressAt(startTime + (turnSeconds * w) / windows));
    }
    const sortedSpeeds = [...speeds].sort((a, b) => a - b);
    if (sortedSpeeds[sortedSpeeds.length - 1] > 3 * Math.max(1e-3, sortedSpeeds[1])) {
      findings.push({
        level: "warning",
        code: "uneven-speed",
        message: "The turn speeds up and slows down. Frames are spread by angle, so it still looks even, but the faster parts can look softer.",
      });
    }

    const turn: number[] = [];
    for (let i = rotation.start; i <= Math.min(samples.length - 1, Math.floor(rotation.end)); i++) turn.push(i);
    const reversed = movesLeft(samples, turn, region);
    const blurrySet = findBlurry(turn.map((i) => samples[i].sharpness));
    const blurry = new Set([...blurrySet].map((k) => turn[k]));
    const fill = toHex(backdropColor(samples));
    const nearestSample = (time: number) => {
      let best = turn[0];
      for (const i of turn) if (Math.abs(samples[i].time - time) < Math.abs(samples[best].time - time)) best = i;
      return best;
    };
    /** The crop for a moment of the video, between the crops of the samples either side. */
    const cropAt = (framing: FramingPlan, time: number): Crop => {
      const crops = framing.crops;
      if (time <= samples[turn[0]].time) return crops[0];
      for (let j = 0; j + 1 < turn.length; j++) {
        const a = samples[turn[j]].time;
        const b = samples[turn[j + 1]].time;
        if (time <= b) return interpolateCrop(crops[j], crops[j + 1], (time - a) / (b - a));
      }
      return crops[crops.length - 1];
    };
    const frameTime = (frame: number) => (frame + 0.5) / pictureRate;

    const source: Source = {
      kind: "video",
      samples,
      turn,
      boxes,
      fill,
      reversed,
      blurry,
      sourceWidth: width,
      sourceHeight: height,
      targets(wanted, framing) {
        const n = Math.min(Math.floor(wanted), distinctFrames, MAX_FRAME_COUNT);
        let frames: number[];
        let sharperPicked = 0;
        // Plenty of measured samples for each frame: let a sharper one next to the ideal spot stand in.
        if (turn.length >= n * 2.5) {
          const selection = selectFrames(progress, samples.map((s) => s.sharpness), rotation.start, rotation.end, n);
          if (selection.indices.length === n) {
            frames = selection.indices.map((i) => frameAt(samples[i].time, pictureRate));
            for (let k = 0; k < n; k++) {
              const low = k ? frames[k - 1] + 1 : firstFrame;
              frames[k] = Math.max(low, Math.min(lastFrame - (n - 1 - k), frames[k]));
            }
            sharperPicked = selection.sharperPicked;
          } else {
            frames = pickVideoFrames(n, timeAt, pictureRate, firstFrame, lastFrame);
          }
        } else {
          frames = pickVideoFrames(n, timeAt, pictureRate, firstFrame, lastFrame);
        }
        let order = frames.map((_, k) => k);
        if (reversed) order = [0, ...order.slice(1).reverse()];
        const targets = order.map((k) => {
          const time = frameTime(frames[k]);
          return { source: frames[k], time, crop: cropAt(framing, time), blurry: blurry.has(nearestSample(time)) };
        });
        return { targets, sharperPicked };
      },
      sampleAt(p, framing) {
        const frame = Math.max(firstFrame, Math.min(lastFrame, frameAt(timeAt(p), pictureRate)));
        return { source: frame, crop: cropAt(framing, frameTime(frame)) };
      },
      async draw(frame, sig, paint) {
        await seekVideo(video, frameTime(frame), sig);
        paint(video, width, height);
      },
      async snapshot(frame, sig) {
        await seekVideo(video, frameTime(frame), sig);
        return createImageBitmap(video);
      },
      close: opened.close,
    };

    const autoFraming = planFraming({ boxes: turn.map((i) => boxes[i]), sourceWidth: width, sourceHeight: height, shape: "auto" });
    findings.push(...commonFindings(samples, turn, autoFraming, fromMotion, width, height));
    if (!measuredFps.measured) {
      findings.push({ level: "info", code: "fps-assumed", message: "This browser can't tell the video's frame rate, so 30 fps is assumed." });
    }
    onProgress?.({ stage: "turn", fraction: 1 });
    const print = await fingerprint;

    return makePlan(source, {
      kind: "video",
      fileName: file.name,
      sourceWidth: width,
      sourceHeight: height,
      durationSec: Math.round(duration * 10) / 10,
      fps: Math.round(pictureRate * 100) / 100,
      fpsMeasured: measuredFps.measured,
      sourceBytes: file.size,
      rotation: rotation.status === "full" ? "detected" : rotation.status === "symmetric" ? "assumed" : "incomplete",
      turnSeconds: Math.round(turnSeconds * 10) / 10,
      fileCount: 1,
      distinctFrames: Math.min(distinctFrames, 100_000),
      findings,
      confirm,
      fingerprint: print,
      fromMotion,
      analysisMs: performance.now() - started,
      report: {
        kind: "video",
        fileName: file.name,
        durationSec: Math.round(duration * 10) / 10,
        sourceWidth: width,
        sourceHeight: height,
        analyzedFrames: samples.length,
        rotation: rotation.status === "full" ? "detected" : rotation.status === "symmetric" ? "assumed" : "incomplete",
        turnSeconds: Math.round(turnSeconds * 10) / 10,
        duplicatesRemoved: 0,
        reversed,
        backgroundColor: fill,
        distinctFrames,
        ...(print ? { fingerprint: print } : {}),
      },
    });
  } catch (error) {
    opened.close();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** Step 1 for photos taken from every side. */
export async function analyzeImages(input: File[], { signal, onProgress }: AnalyzeOptions = {}): Promise<SpinPlan> {
  const started = performance.now();
  onProgress?.({ stage: "read", fraction: 0 });
  const usable = input.filter(isImageFile);
  const skipped = input.length - usable.length;
  if (usable.length < MIN_PHOTOS) {
    throw new SpinInputError("too-few", `Add at least ${MIN_PHOTOS} photos (36 to 72 is best).`, [
      skipped ? `${skipped} file(s) weren't JPEG, PNG or WebP photos and were left out.` : "Take a photo every 5 to 10 degrees as the product turns.",
    ]);
  }
  if (usable.length > MAX_PHOTOS) {
    throw new SpinInputError("too-many", `Use at most ${MAX_PHOTOS} photos.`, ["36 to 72 photos make a smooth spin."]);
  }
  const files = sortPhotos(usable);
  const fingerprint = fingerprintFiles(files);
  const findings: Finding[] = [];
  if (skipped) findings.push({ level: "warning", code: "skipped-files", message: `${skipped} file(s) weren't JPEG, PNG or WebP photos and were left out.` });

  // Sizes first: photos of a different shape than most can't share one crop.
  onProgress?.({ stage: "analyze", fraction: 0 });
  const samples: Sample[] = [];
  const kept: File[] = [];
  let big: ReturnType<typeof makeCanvas> | null = null;
  let small: ReturnType<typeof makeCanvas> | null = null;
  let size: Size | null = null;
  let otherShape = 0;
  for (const [i, file] of files.entries()) {
    checkCancelled(signal);
    const bitmap = await decodeImage(file);
    try {
      if (!size) {
        size = { width: bitmap.width, height: bitmap.height };
        const bigSize = fitSize(size.width, size.height, SHARPNESS_SIZE);
        const smallSize = fitSize(size.width, size.height, ANALYSIS_SIZE);
        big = makeCanvas(bigSize.width, bigSize.height, true);
        small = makeCanvas(smallSize.width, smallSize.height, true);
      }
      if (Math.abs(bitmap.width / bitmap.height - size.width / size.height) > 0.02) {
        otherShape++;
        continue;
      }
      samples.push(measure(bitmap, big!, small!, kept.length));
      kept.push(file);
    } finally {
      bitmap.close();
    }
    onProgress?.({ stage: "analyze", fraction: (i + 1) / files.length });
    await nextTick();
  }
  if (otherShape) findings.push({ level: "warning", code: "other-shape", message: `${otherShape} photo(s) had a different shape from the others and were left out.` });
  if (samples.length < MIN_PHOTOS) {
    throw new SpinInputError("too-few", `Only ${samples.length} photos have the same shape; add at least ${MIN_PHOTOS}.`);
  }

  onProgress?.({ stage: "turn", fraction: 0 });
  await nextTick();
  const { region, boxes, fromMotion } = productRegion(samples);
  const distance = memoDistance(samples, region);
  const all = samples.map((_, i) => i);
  const duplicates = findDuplicates(all, distance, true);
  const picked = all.filter((k) => !duplicates.has(k));
  if (duplicates.size) {
    findings.push({ level: "info", code: "duplicates", message: `${duplicates.size} photo(s) looked the same as the one before and were left out.` });
  }

  // A whole turn: going on from the last photo leads back to the first, so round the join the
  // photos look as alike as they do anywhere else. Seen from the first photo, the ones just before
  // it (at the end) look like the ones just after it, and likewise seen from the last photo. (One
  // pair alone can't tell: photos a few degrees apart already differ about as much as far ones.)
  const count = picked.length;
  const reach = Math.max(1, Math.min(3, Math.floor(count / 6)));
  let near = 0;
  let across = 0;
  for (let k = 1; k <= reach; k++) {
    near += distance(picked[0], picked[k]) + distance(picked[count - 1], picked[count - 1 - k]);
    across += distance(picked[0], picked[count - k]) + distance(picked[count - 1], picked[k - 1]);
  }
  const incomplete = across > 1.5 * near + 0.01 * reach;
  let confirm: Confirmation | null = null;
  if (incomplete) {
    confirm = {
      title: "These photos may not go all the way round",
      message:
        "The last photo looks quite different from the first, so the spin may jump between them. Use them anyway, or add the photos that complete the turn.",
    };
    findings.push({ level: "warning", code: "incomplete", message: "The photos may not go all the way round, so the last and first frames may not join up." });
  }
  onProgress?.({ stage: "turn", fraction: 1 });

  const reversed = movesLeft(samples, picked, region);
  const blurrySet = findBlurry(picked.map((i) => samples[i].sharpness));
  const blurry = new Set([...blurrySet].map((k) => picked[k]));
  const fill = toHex(backdropColor(samples));
  const sourceWidth = size!.width;
  const sourceHeight = size!.height;

  const source: Source = {
    kind: "images",
    samples,
    turn: picked,
    boxes,
    fill,
    reversed,
    blurry,
    sourceWidth,
    sourceHeight,
    targets(wanted, framing) {
      const chosen = evenIndices(picked.length, Math.min(wanted, picked.length));
      let order = chosen.map((_, k) => k);
      if (reversed) order = [0, ...order.slice(1).reverse()];
      const targets = order.map((k) => {
        const j = chosen[k];
        const sample = picked[j];
        return { source: sample, time: sample, crop: framing.crops[j], blurry: blurry.has(sample) };
      });
      return { targets, sharperPicked: 0 };
    },
    sampleAt(p, framing) {
      const j = Math.min(picked.length - 1, Math.floor(p * picked.length));
      return { source: picked[j], crop: framing.crops[j] };
    },
    async draw(index, sig, paint) {
      checkCancelled(sig);
      const bitmap = await decodeImage(kept[index]);
      try {
        paint(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    },
    async snapshot(index, sig) {
      checkCancelled(sig);
      return decodeImage(kept[index]);
    },
    close: () => undefined,
  };

  const autoFraming = planFraming({ boxes: picked.map((i) => boxes[i]), sourceWidth, sourceHeight, shape: "auto" });
  findings.push(...commonFindings(samples, picked, autoFraming, fromMotion, sourceWidth, sourceHeight));
  const print = await fingerprint;

  return makePlan(source, {
    kind: "images",
    fileName: kept[0]?.name ?? "photos",
    sourceWidth,
    sourceHeight,
    durationSec: null,
    fps: null,
    fpsMeasured: false,
    sourceBytes: usable.reduce((sum, f) => sum + f.size, 0),
    rotation: incomplete ? "incomplete" : "assumed",
    turnSeconds: null,
    fileCount: input.length,
    distinctFrames: picked.length,
    findings,
    confirm,
    fingerprint: print,
    fromMotion,
    analysisMs: performance.now() - started,
    report: {
      kind: "images",
      fileName: kept[0]?.name,
      fileCount: input.length,
      sourceWidth,
      sourceHeight,
      analyzedFrames: samples.length,
      rotation: incomplete ? "incomplete" : "assumed",
      duplicatesRemoved: duplicates.size,
      reversed,
      backgroundColor: fill,
      distinctFrames: picked.length,
      ...(print ? { fingerprint: print } : {}),
    },
  });
}
