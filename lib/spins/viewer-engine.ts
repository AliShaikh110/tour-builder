import { networkInfo } from "./delivery";
import { FrameLoader, type LoaderFrame, type LoaderStats } from "./frame-loader";
import type { SpinSettings } from "./types";

// The 360° product spin viewer, without React: draws the current frame on a canvas and turns
// through the frames as the visitor drags, flicks, pinches or lets it turn by itself.
//
// Frames are numbered so that going forward moves the front of the product to the right, so
// dragging right goes forward and the product follows the finger.

export type EngineFrame = LoaderFrame;

export interface EngineOptions {
  frames: EngineFrame[];
  startIndex: number;
  settings: SpinSettings;
  /** The stored frames' size, and their WebP quality (for resized copies). */
  width: number;
  height: number;
  quality: number;
  /** A frame's file is gone: the spin changed since it was loaded. */
  onMissing?: () => void;
  /** The start frame as a server-rendered <img>, used as the first frame (not downloaded again). */
  poster?: HTMLImageElement | null;
}

export interface EngineState {
  /** The frame on screen (0-based). */
  frame: number;
  zoom: number;
  playing: boolean;
  /** Frames of the stage loading now that are loaded, out of `total`. */
  loaded: number;
  total: number;
  /** Something is on screen. */
  ready: boolean;
  /** The visitor has dragged at least once. */
  interacted: boolean;
  /** No frame could be loaded. */
  failed: boolean;
}

/** How quickly a flick slows down (ms for the speed to drop to about a third). */
const INERTIA_DECAY_MS = 320;
const ZOOM_EASE_MS = 70;

const mod = (value: number, n: number) => ((value % n) + n) % n;

/** How far (CSS pixels) a press must move before it counts as turning: more for a finger, which may be scrolling the page. */
const DRAG_SLOP = { touch: 10, pen: 6, mouse: 3 } as const;

/**
 * What a press that has moved (dx, dy) is: still too little to tell ("wait"), the visitor turning
 * (or, zoomed in, panning) the product ("turn"), or a finger scrolling the page past it ("scroll":
 * mostly up or down; the browser takes it over). Only "turn" counts as interaction, so a visitor
 * scrolling a shop page on a phone doesn't make the spin download every frame.
 */
export function dragIntent(dx: number, dy: number, pointerType: string, zoomed = false): "wait" | "turn" | "scroll" {
  const slop = pointerType === "touch" ? DRAG_SLOP.touch : pointerType === "pen" ? DRAG_SLOP.pen : DRAG_SLOP.mouse;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < slop && ay < slop) return "wait";
  // Zoomed in, a drag in any direction pans; a mouse can't scroll the page by dragging.
  if (zoomed || pointerType !== "touch") return "turn";
  return ax > ay ? "turn" : "scroll";
}

interface Drag {
  x: number;
  y: number;
  position: number;
  panX: number;
  panY: number;
  pointerType: string;
  /** Moved far enough, the right way, to be turning it. */
  confirmed: boolean;
  /** A finger scrolling the page: the rest of this press is left alone. */
  scrolling: boolean;
}

export class SpinEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private frames: EngineFrame[] = [];
  private settings!: SpinSettings;
  private onState: (state: EngineState) => void;
  private loader: FrameLoader;
  private aspect = 1;
  /** Which way the turn last went (1: forward), for loading ahead of it. */
  private direction: 1 | -1 = 1;
  private reducedMotion = false;
  /**
   * Doesn't turn by itself at first: the visitor asked for less motion, or for less data (Data
   * Saver, a slow connection: turning needs frames all round). The play button still starts it.
   */
  private startsStill = false;

  /** Where in the turn we are, in frames; fractional while moving. */
  private position = 0;
  private zoom = 1;
  private targetZoom = 1;
  private panX = 0;
  private panY = 0;
  private zoomFocus = { x: 0, y: 0 };
  private velocity = 0;
  private playing = false;
  /** The visitor pressed pause: don't start again by ourselves. */
  private userPaused = false;
  private interacted = false;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;

  private pointers = new Map<number, { x: number; y: number }>();
  private drag: Drag | null = null;
  private pinch: { distance: number; zoom: number } | null = null;
  private moves: { t: number; position: number }[] = [];
  private lastTap = 0;

  private raf = 0;
  private lastTime = 0;
  private onScreen = true;
  private pageVisible = true;
  private get visible(): boolean {
    return this.onScreen && this.pageVisible;
  }
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private lastState = "";
  private drewSomething = false;
  private lastIndex = -1;
  private destroyed = false;
  private cleanups: (() => void)[] = [];

  constructor(canvas: HTMLCanvasElement, options: EngineOptions, onState: (state: EngineState) => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas 2D is not available.");
    this.ctx = ctx;
    this.onState = onState;
    this.reducedMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const network = networkInfo();
    this.startsStill = this.reducedMotion || network.saveData || network.slow;
    this.loader = new FrameLoader({
      frames: options.frames,
      width: options.width,
      height: options.height,
      quality: options.quality,
      startIndex: options.startIndex,
      autoplay: options.settings.autoplay && !this.startsStill,
      onReady: () => this.wake(),
      onMissing: options.onMissing,
      poster: options.poster,
    });
    this.update(options, true);
    this.listen();
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /** New frames or settings (the editor changes them live). Images already loaded are kept. */
  update({ frames, startIndex, settings, width, height, quality }: EngineOptions, first = false): void {
    const framesChanged = frames.length !== this.frames.length || frames.some((f, i) => f.full !== this.frames[i]?.full);
    const autoplayChanged = first || settings.autoplay !== this.settings?.autoplay;
    this.frames = frames;
    this.settings = settings;
    this.aspect = width > 0 && height > 0 ? width / height : 1;
    this.loader.setSize(width, height, quality);
    if (first || framesChanged || autoplayChanged) {
      this.loader.setFrames(frames, startIndex, settings.autoplay && !this.startsStill);
    }
    if (first || framesChanged) {
      this.position = frames.length ? mod(startIndex, frames.length) : 0;
      this.velocity = 0;
      this.lastIndex = -1;
    }
    if (autoplayChanged) {
      this.userPaused = false;
      this.playing = settings.autoplay && !this.startsStill && frames.length > 1;
    }
    if (this.targetZoom > settings.maxZoom) this.zoomTo(settings.maxZoom);
    this.wake();
  }

  goTo(index: number): void {
    if (!this.frames.length) return;
    this.velocity = 0;
    this.position = mod(index, this.frames.length);
    this.pause(false);
    this.wake();
  }

  play(): void {
    if (this.frames.length < 2) return;
    // Turning by itself needs only the first stage of frames.
    this.loader.showIntent();
    this.userPaused = false;
    this.playing = true;
    this.clearResume();
    this.wake();
  }

  /** `byVisitor`: a pause the visitor asked for, so it doesn't start again by itself. */
  pause(byVisitor = true): void {
    if (byVisitor) this.userPaused = true;
    this.playing = false;
    this.clearResume();
    this.emit();
  }

  togglePlay(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Zooms by a factor around a point (CSS pixels from the canvas's top left; default: centre). */
  zoomBy(factor: number, x = this.cssWidth / 2, y = this.cssHeight / 2): void {
    this.zoomTo(this.targetZoom * factor, x, y);
  }

  zoomTo(level: number, x = this.cssWidth / 2, y = this.cssHeight / 2): void {
    const max = Math.max(1, this.settings.maxZoom);
    const wasZoomed = this.targetZoom > 1;
    this.targetZoom = Math.max(1, Math.min(max, level));
    this.zoomFocus = { x: x - this.cssWidth / 2, y: y - this.cssHeight / 2 };
    if (this.targetZoom > 1) this.pause(false);
    else if (wasZoomed) this.scheduleResume();
    this.loader.setZoom(this.targetZoom);
    this.updateTouchAction();
    this.wake();
  }

  /** Steps one frame forward or back (keyboard). */
  step(direction: 1 | -1): void {
    this.direction = direction;
    this.goTo(Math.round(this.position) + direction);
    this.noteInteraction();
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.clearResume();
    for (const cleanup of this.cleanups) cleanup();
    this.loader.destroy();
  }

  /** What has been downloaded and decoded (for measuring). */
  stats(): LoaderStats {
    return this.loader.stats();
  }

  private current(): number {
    return this.frames.length ? mod(Math.round(this.position), this.frames.length) : 0;
  }

  /** Tells the loader where the turn is, so it loads (and keeps decoded) the frames around it first. */
  private follow(): void {
    const index = this.current();
    if (index === this.lastIndex) return;
    this.lastIndex = index;
    // Turned by the visitor (a drag, a flick, the keys), not by itself: that is what unlocks more frames.
    this.loader.setPosition(index, this.direction, !this.playing);
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.cssWidth = Math.max(1, rect.width);
    this.cssHeight = Math.max(1, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const width = Math.round(this.cssWidth * this.dpr);
    const height = Math.round(this.cssHeight * this.dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.clampPan();
    this.loader.setDisplayWidth(this.baseSize().width * this.dpr);
    this.draw();
  }

  /** The frame's size on screen at zoom 1 (fitted inside the canvas). */
  private baseSize(): { width: number; height: number } {
    const width = Math.min(this.cssWidth, this.cssHeight * this.aspect);
    return { width, height: width / this.aspect };
  }

  private clampPan(): void {
    const base = this.baseSize();
    const maxX = Math.max(0, (base.width * this.zoom - this.cssWidth) / 2);
    const maxY = Math.max(0, (base.height * this.zoom - this.cssHeight) / 2);
    this.panX = Math.max(-maxX, Math.min(maxX, this.panX));
    this.panY = Math.max(-maxY, Math.min(maxY, this.panY));
  }

  private draw(): void {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.settings.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const frame = this.frames.length ? this.loader.frameFor(this.current()) : null;
    if (!frame) return;
    const { image } = frame;
    this.drewSomething = true;
    const base = this.baseSize();
    const width = base.width * this.zoom;
    const height = base.height * this.zoom;
    const x = (this.cssWidth - width) / 2 + this.panX;
    const y = (this.cssHeight - height) / 2 + this.panY;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, x, y, width, height);
  }

  // ---------------------------------------------------------------------------
  // The animation loop: runs only while something moves.
  // ---------------------------------------------------------------------------

  private wake(): void {
    if (this.destroyed || this.raf) return;
    this.lastTime = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    const dt = Math.min(64, now - this.lastTime);
    this.lastTime = now;
    const n = this.frames.length;
    let moving = false;

    if (n > 1 && this.visible) {
      if (this.playing && !this.drag && this.targetZoom === 1) {
        const direction = this.settings.spinDirection === "right" ? 1 : -1;
        this.direction = direction;
        this.position += (direction * n * dt) / (this.settings.turnSeconds * 1000);
        moving = true;
      } else if (this.velocity && !this.drag) {
        this.direction = this.velocity > 0 ? 1 : -1;
        this.position += this.velocity * dt;
        this.velocity *= Math.exp(-dt / INERTIA_DECAY_MS);
        if (Math.abs(this.velocity) < 0.0015) {
          this.velocity = 0;
          this.scheduleResume();
        }
        moving = true;
      }
      this.position = mod(this.position, n);
    }

    if (Math.abs(this.targetZoom - this.zoom) > 0.001) {
      const next = this.zoom + (this.targetZoom - this.zoom) * (1 - Math.exp(-dt / ZOOM_EASE_MS));
      const ratio = next / this.zoom;
      // Keep the point under the focus where it is.
      this.panX = this.zoomFocus.x - (this.zoomFocus.x - this.panX) * ratio;
      this.panY = this.zoomFocus.y - (this.zoomFocus.y - this.panY) * ratio;
      this.zoom = next;
      moving = true;
    } else if (this.zoom !== this.targetZoom) {
      this.zoom = this.targetZoom;
    }
    if (this.zoom === 1) {
      this.panX = 0;
      this.panY = 0;
    }
    this.clampPan();
    this.follow();
    this.draw();
    this.emit();
    // Only while something moves: new frames wake it up again when they are ready.
    if (moving) this.raf = requestAnimationFrame(this.tick);
  };

  private emit(): void {
    const { loaded, total, failed } = this.loader.progress();
    const state: EngineState = {
      frame: this.current(),
      zoom: Math.round(this.targetZoom * 100) / 100,
      playing: this.playing,
      loaded,
      total,
      ready: this.drewSomething,
      interacted: this.interacted,
      failed: failed && !this.drewSomething,
    };
    const key = JSON.stringify(state);
    if (key === this.lastState) return;
    this.lastState = key;
    this.onState(state);
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------

  private noteInteraction(): void {
    this.interacted = true;
    this.loader.interact();
    this.clearResume();
    if (this.playing) this.pause(false);
  }

  private clearResume(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  /** Turns by itself again a while after the visitor lets go, if the settings say so. */
  private scheduleResume(): void {
    this.clearResume();
    const delay = this.settings.resumeAutoplayMs;
    if (!this.settings.autoplay || this.reducedMotion || delay === null || this.userPaused || this.frames.length < 2) return;
    this.resumeTimer = setTimeout(() => {
      if (this.targetZoom === 1 && !this.drag && !this.userPaused) {
        this.playing = true;
        this.wake();
      }
    }, delay);
  }

  private local(event: { clientX: number; clientY: number }) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private updateTouchAction(): void {
    // While zoomed in, every direction pans the product; otherwise the page may still scroll up and down.
    this.canvas.style.touchAction = this.targetZoom > 1 ? "none" : "pan-y";
  }

  private listen(): void {
    const canvas = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window | Document,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler as EventListener, options);
      this.cleanups.push(() => target.removeEventListener(type, handler as EventListener, options));
    };

    on(canvas, "pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      const point = this.local(event);
      this.pointers.set(event.pointerId, point);
      // A mouse press is interest; a finger may be starting to scroll the page (only a tap or turn counts).
      if (event.pointerType !== "touch") this.loader.showIntent();
      this.velocity = 0;
      // A mouse (or pen) press holds the rotation at once, as grabbing it; a finger only once it turns it or taps.
      if (event.pointerType !== "touch" && this.playing) this.pause(false);
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.targetZoom };
        this.drag = null;
        this.noteInteraction();
      } else if (this.pointers.size === 1) {
        this.drag = { ...point, position: this.position, panX: this.panX, panY: this.panY, pointerType: event.pointerType, confirmed: false, scrolling: false };
        this.moves = [{ t: performance.now(), position: this.position }];
        canvas.style.cursor = "grabbing";
      }
      this.emit();
    });

    on(canvas, "pointermove", (event) => {
      if (!this.pointers.has(event.pointerId)) return;
      const point = this.local(event);
      this.pointers.set(event.pointerId, point);
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        this.zoomTo(this.pinch.zoom * (distance / this.pinch.distance), (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      const drag = this.drag;
      if (!drag || drag.scrolling) return;
      if (!drag.confirmed) {
        const intent = dragIntent(point.x - drag.x, point.y - drag.y, drag.pointerType, this.targetZoom > 1);
        if (intent === "wait") return;
        if (intent === "scroll") {
          drag.scrolling = true;
          return;
        }
        // Turning it: from here on (so the first few pixels don't make it jump).
        Object.assign(drag, { x: point.x, y: point.y, position: this.position, panX: this.panX, panY: this.panY, confirmed: true });
        this.moves = [{ t: performance.now(), position: this.position }];
        this.noteInteraction();
      }
      const dx = point.x - drag.x;
      const dy = point.y - drag.y;
      if (this.targetZoom > 1) {
        this.panX = drag.panX + dx;
        this.panY = drag.panY + dy;
        this.clampPan();
      } else if (this.frames.length > 1) {
        const n = this.frames.length;
        const next = drag.position + (dx / this.cssWidth) * n * this.settings.dragSensitivity;
        if (next !== this.position) this.direction = next > this.position ? 1 : -1;
        this.position = next;
        const now = performance.now();
        this.moves.push({ t: now, position: this.position });
        while (this.moves.length > 2 && now - this.moves[0].t > 100) this.moves.shift();
      }
      this.wake();
    });

    const release = (event: PointerEvent) => {
      if (!this.pointers.delete(event.pointerId)) return;
      if (this.pointers.size < 2) this.pinch = null;
      if (this.pointers.size === 1) {
        // One finger left after a pinch: carry on from here without a jump.
        const [point] = [...this.pointers.values()];
        this.drag = {
          ...point,
          position: this.position,
          panX: this.panX,
          panY: this.panY,
          pointerType: event.pointerType,
          confirmed: true,
          scrolling: false,
        };
        return;
      }
      if (this.pointers.size) return;
      canvas.style.cursor = "";
      const drag = this.drag;
      this.drag = null;
      if (!drag) return this.scheduleResume();

      if (!drag.confirmed) {
        // A finger that scrolled the page (the browser took it over): nothing happened to the spin.
        if (drag.scrolling || event.type === "pointercancel") {
          if (drag.pointerType !== "touch") this.scheduleResume();
          return;
        }
        // A tap. Twice quickly: zoom in there, or back out.
        const point = this.local(event);
        const now = performance.now();
        if (now - this.lastTap < 320 && this.settings.maxZoom > 1) {
          this.lastTap = 0;
          if (this.targetZoom > 1) this.zoomTo(1);
          else this.zoomTo(Math.min(this.settings.maxZoom, 2.5), point.x, point.y);
          return;
        }
        this.lastTap = now;
        this.loader.showIntent();
        // Once: holds the rotation for a moment (a mouse press already did).
        if (this.playing) this.pause(false);
        return this.scheduleResume();
      }

      // A flick keeps turning for a moment.
      const first = this.moves[0];
      const last = this.moves[this.moves.length - 1];
      const elapsed = last && first ? last.t - first.t : 0;
      // A flick keeps it turning, unless the visitor asked for less motion.
      if (this.settings.inertia && !this.reducedMotion && this.targetZoom === 1 && elapsed > 10 && performance.now() - last.t < 60) {
        this.velocity = Math.max(-0.12, Math.min(0.12, (last.position - first.position) / elapsed));
        if (Math.abs(this.velocity) < 0.004) this.velocity = 0;
      }
      if (this.velocity) this.wake();
      else this.scheduleResume();
    };
    on(canvas, "pointerup", release);
    on(canvas, "pointercancel", release);

    on(
      canvas,
      "wheel",
      (event) => {
        // Zoom with a trackpad pinch (ctrl + wheel), in fullscreen, or once zoomed in; otherwise
        // let the page scroll, as an embed in a shop page should.
        const fullscreen = document.fullscreenElement?.contains(canvas) || canvas.closest("[data-spin-fullscreen]");
        if (!(event.ctrlKey || fullscreen || this.targetZoom > 1) || this.settings.maxZoom <= 1) return;
        event.preventDefault();
        const point = this.local(event);
        this.noteInteraction();
        this.zoomBy(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0025)), point.x, point.y);
      },
      { passive: false },
    );

    const observer = new ResizeObserver(() => this.resize());
    observer.observe(canvas);
    this.cleanups.push(() => observer.disconnect());

    // Off screen (an embed far down a page, a hidden tab): stop drawing, and loading more.
    const visibility = new IntersectionObserver(([entry]) => {
      this.onScreen = entry.isIntersecting;
      this.loader.setVisible(this.visible);
      if (this.visible) this.wake();
    });
    visibility.observe(canvas);
    this.cleanups.push(() => visibility.disconnect());
    const pageShown = () => {
      this.pageVisible = document.visibilityState !== "hidden";
      this.loader.setVisible(this.visible);
      if (this.visible) this.wake();
    };
    document.addEventListener("visibilitychange", pageShown);
    this.cleanups.push(() => document.removeEventListener("visibilitychange", pageShown));

    // About to be turned (a mouse over it, or keyboard focus): worth having the first frames ready.
    // Not a finger landing on it: that may be the start of a page scroll (a tap or turn counts instead).
    const intent = () => this.loader.showIntent();
    on(canvas, "pointerenter", (event) => {
      if (event.pointerType !== "touch") intent();
    });
    const focusTarget = canvas.parentElement ?? canvas;
    focusTarget.addEventListener("focusin", intent);
    this.cleanups.push(() => focusTarget.removeEventListener("focusin", intent));

    this.resize();
    this.updateTouchAction();
  }
}
