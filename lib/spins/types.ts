// 360° Product Spin: the shapes the backend's /api/spins routes use (its modules/spins/schemas.ts).

export type SpinStatus = "draft" | "published";

/** One photo in the turn. Excluded frames stay in the project, so they can be put back. */
export interface SpinFrame {
  id: string;
  /** Media id of the full-size image. */
  mediaKey: string;
  /**
   * Media id of a small preview. Only stored where the storage can't make smaller copies on
   * delivery (ImageKit can, so spins there have none).
   */
  thumbKey?: string;
  excluded?: boolean;
  /** Marked by the automatic processing: softer than the other frames. */
  blurry?: boolean;
}

export type SpinDirection = "left" | "right";
export type SpinTheme = "dark" | "light";
export type ControlsPosition = "bottom" | "bottom-right" | "top-right";

export interface SpinSettings {
  /** Turn by itself until the visitor takes over. */
  autoplay: boolean;
  /** Seconds for one whole turn while turning by itself. */
  turnSeconds: number;
  /** Which way the front of the product moves while turning by itself. */
  spinDirection: SpinDirection;
  /** How much of a turn a drag across the whole viewer makes. */
  dragSensitivity: number;
  /** Keep turning (slowing down) after a quick drag. */
  inertia: boolean;
  /** Start turning by itself again this long after the visitor lets go; null: don't. */
  resumeAutoplayMs: number | null;
  /** The furthest the visitor can zoom in (1: no zoom). */
  maxZoom: number;
  controls: { autoplay: boolean; zoom: boolean; fullscreen: boolean; hint: boolean };
  theme: SpinTheme;
  controlsPosition: ControlsPosition;
  background: string;
  accent: string;
  /** The frame the viewer opens at (null: the first one shown). */
  startFrameId: string | null;
}

/** What the frames were made from and what the automatic processing found. */
export interface SpinSource {
  kind: "video" | "images";
  fileName?: string;
  fileCount?: number;
  durationSec?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  analyzedFrames?: number;
  /** detected: the turn was found in the video; assumed: photos, taken to be one turn; incomplete: not a whole turn. */
  rotation?: "detected" | "assumed" | "incomplete";
  turnSeconds?: number;
  centered?: boolean;
  stabilized?: boolean;
  /** Frames swapped for a sharper one next to them. */
  sharperPicked?: number;
  duplicatesRemoved?: number;
  blurryFrames?: number;
  /** The frame order was reversed so dragging follows the finger. */
  reversed?: boolean;
  backgroundColor?: string;
  warnings?: string[];
  processedAt?: string;
  /** The creator's settings: frame count, resize (null: the native size), WebP quality, framing. */
  config?: { frameCount: number; resize: { width: number; height: number } | null; quality: number; shape: "auto" | "square" | "original" };
  /** The same video (or photos) gives the same fingerprint; with configKey it finds the same spin. */
  fingerprint?: string;
  configKey?: string;
  /** Different pictures the turn holds (the most frames possible without repeats). */
  distinctFrames?: number;
  /** The frames' size before any resizing. */
  nativeWidth?: number;
  nativeHeight?: number;
  /** Bytes of the images made (previews included), and how long making them took. */
  outputBytes?: number;
  processingMs?: number;
  encoding?: "webp" | "jpeg";
  /** What the source check found (warnings and notes; errors stop processing). */
  findings?: { level: "warning" | "info"; code: string; message: string }[];
}

export interface Spin {
  id: string;
  title: string;
  status: SpinStatus;
  /** Every frame's size in pixels; null before the first frames. */
  width: number | null;
  height: number | null;
  frames: SpinFrame[];
  settings: SpinSettings;
  source: SpinSource | null;
  /** Goes up each time the frame images are replaced. */
  revision: number;
  /** The WebP quality the frames were saved at (used for resized copies on delivery). */
  quality: number;
  /** Bytes the spin keeps in storage (null on the public copy). */
  storageBytes: number | null;
  createdAt: number;
  updatedAt: number;
  /** Media id → URL. */
  media: Record<string, string>;
}

/** One card in the list of spins. */
export interface SpinSummary {
  id: string;
  title: string;
  status: SpinStatus;
  frameCount: number;
  width: number | null;
  height: number | null;
  sourceKind: "video" | "images" | null;
  coverUrl: string | null;
  storageBytes: number;
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_SPIN_SETTINGS: SpinSettings = {
  autoplay: true,
  turnSeconds: 8,
  spinDirection: "right",
  dragSensitivity: 1,
  inertia: true,
  resumeAutoplayMs: 4000,
  maxZoom: 2.5,
  controls: { autoplay: true, zoom: true, fullscreen: true, hint: true },
  theme: "light",
  controlsPosition: "bottom",
  background: "#ffffff",
  accent: "#e8a33c",
  startFrameId: null,
};

/** The frames visitors see, in order. */
export function shownFrames(spin: Pick<Spin, "frames">): SpinFrame[] {
  return spin.frames.filter((f) => !f.excluded);
}

/** Where the viewer opens: the start frame's place among the frames shown. */
export function startIndex(spin: Pick<Spin, "frames" | "settings">): number {
  const index = shownFrames(spin).findIndex((f) => f.id === spin.settings.startFrameId);
  return Math.max(0, index);
}

/** The shown frames as the viewer takes them: the frame's address, and its stored preview's if it has one. */
export function viewerFrames(spin: Pick<Spin, "frames" | "media">): { full: string; thumb: string | null }[] {
  return shownFrames(spin)
    .map((f) => ({ full: spin.media[f.mediaKey], thumb: (f.thumbKey && spin.media[f.thumbKey]) || null }))
    .filter((f) => Boolean(f.full));
}
