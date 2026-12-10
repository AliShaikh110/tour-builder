"use client";

import { Hand, Maximize, Minimize, Pause, Play, ZoomIn, ZoomOut, type LucideIcon } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from "react";
import type { PosterSources } from "@/lib/spins/delivery";
import { SpinEngine, type EngineFrame, type EngineState } from "@/lib/spins/viewer-engine";
import type { SpinSettings } from "@/lib/spins/types";
import { cn } from "@/lib/utils";

export interface SpinViewerHandle {
  goTo: (index: number) => void;
  pause: () => void;
}

const EMPTY_STATE: EngineState = {
  frame: 0,
  zoom: 1,
  playing: false,
  loaded: 0,
  total: 0,
  ready: false,
  interacted: false,
  failed: false,
};

function ControlButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  pressed,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className="flex size-9 items-center justify-center rounded-full transition-[background-color,opacity] outline-none hover:bg-[var(--spin-hover)] focus-visible:ring-2 focus-visible:ring-[var(--spin-accent)] disabled:opacity-35 @md:size-10"
    >
      <Icon className="size-[18px]" aria-hidden="true" />
    </button>
  );
}

/**
 * The interactive product spin: drag (or swipe) to turn, flick to keep it turning, pinch, wheel
 * (with Ctrl or in fullscreen) or double-tap to zoom, plus the controls the settings ask for.
 * It fills its parent, and starts only when it comes near the screen (until then it holds its
 * place with the spin's background and a loading sign).
 */
export function SpinViewer({
  frames,
  startIndex,
  settings,
  title,
  width,
  height,
  quality,
  className,
  onFrameChange,
  onMissing,
  poster,
  eager = false,
  ref,
}: {
  frames: EngineFrame[];
  startIndex: number;
  settings: SpinSettings;
  title: string;
  /** The stored frames' size and WebP quality. */
  width: number;
  height: number;
  quality: number;
  className?: string;
  onFrameChange?: (index: number) => void;
  /** A frame's file is gone: the spin was changed since it was loaded. */
  onMissing?: () => void;
  /**
   * The start frame as a plain <img>, in the server's HTML: on screen before any script runs, and
   * then the viewer's first frame (it isn't downloaded again).
   */
  poster?: PosterSources | null;
  /**
   * Start at once instead of when near the screen. For embeds: the <iframe> is already loaded
   * lazily by the host page, and inside another site's iframe the "near" margin isn't applied.
   */
  eager?: boolean;
  ref?: Ref<SpinViewerHandle>;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<SpinEngine | null>(null);
  const [state, setState] = useState<EngineState>(EMPTY_STATE);
  const [fullscreen, setFullscreen] = useState<"off" | "native" | "fallback">("off");
  const [near, setNear] = useState(eager);
  const posterRef = useRef<HTMLImageElement>(null);
  const onFrameChangeRef = useRef(onFrameChange);
  const onMissingRef = useRef(onMissing);
  // What the engine starts with; later changes reach it through update() below.
  const options = useRef({ frames, startIndex, settings, width, height, quality });

  useEffect(() => {
    onFrameChangeRef.current = onFrameChange;
    onMissingRef.current = onMissing;
    options.current = { frames, startIndex, settings, width, height, quality };
  });

  // Nothing loads until the viewer is near the screen (several embeds down a page start one by one).
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || eager) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setNear(true);
        observer.disconnect();
      },
      { rootMargin: "300px" },
    );
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [eager]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !near) return;
    let lastFrame = -1;
    const engine = new SpinEngine(canvas, { ...options.current, poster: posterRef.current, onMissing: () => onMissingRef.current?.() }, (next) => {
      setState(next);
      if (next.frame !== lastFrame) {
        lastFrame = next.frame;
        onFrameChangeRef.current?.(next.frame);
      }
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, [near]);

  useEffect(() => {
    engineRef.current?.update({ frames, startIndex, settings, width, height, quality });
  }, [frames, startIndex, settings, width, height, quality]);

  useImperativeHandle(ref, () => ({
    goTo: (index) => engineRef.current?.goTo(index),
    pause: () => engineRef.current?.pause(),
  }));

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === wrapperRef.current ? "native" : "off");
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  async function toggleFullscreen() {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    if (fullscreen === "native") return void document.exitFullscreen().catch(() => undefined);
    if (fullscreen === "fallback") return setFullscreen("off");
    // iPhones have no fullscreen for elements: cover the page instead.
    if (!wrapper.requestFullscreen) return setFullscreen("fallback");
    try {
      await wrapper.requestFullscreen();
    } catch {
      setFullscreen("fallback");
    }
  }

  function handleKey(event: KeyboardEvent) {
    const engine = engineRef.current;
    if (!engine || event.altKey || event.metaKey || event.ctrlKey) return;
    const keys: Record<string, () => void> = {
      ArrowRight: () => engine.step(1),
      ArrowLeft: () => engine.step(-1),
      "+": () => engine.zoomBy(1.4),
      "=": () => engine.zoomBy(1.4),
      "-": () => engine.zoomBy(1 / 1.4),
      "0": () => engine.zoomTo(1),
      " ": () => engine.togglePlay(),
      k: () => engine.togglePlay(),
      f: () => void toggleFullscreen(),
      Escape: () => fullscreen === "fallback" && setFullscreen("off"),
    };
    const action = keys[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  const light = settings.theme === "light";
  const { controls } = settings;
  const canZoom = controls.zoom && settings.maxZoom > 1;
  const canPlay = controls.autoplay && frames.length > 1;
  const showControls = canPlay || canZoom || controls.fullscreen;
  const loading = state.total > 1 && state.loaded < state.total;
  const style = {
    "--spin-accent": settings.accent,
    "--spin-hover": light ? "rgb(0 0 0 / 0.07)" : "rgb(255 255 255 / 0.14)",
    background: settings.background,
  } as CSSProperties;

  return (
    <div
      ref={wrapperRef}
      data-spin-fullscreen={fullscreen === "fallback" ? "" : undefined}
      role="region"
      aria-roledescription="360° product view"
      aria-label={`${title}: drag or use the arrow keys to turn it`}
      tabIndex={0}
      onKeyDown={handleKey}
      style={style}
      className={cn(
        "group/spin @container relative isolate size-full overflow-hidden outline-none select-none focus-visible:ring-2 focus-visible:ring-[var(--spin-accent)] focus-visible:ring-inset",
        fullscreen === "fallback" && "fixed inset-0 z-[100] h-dvh w-screen",
        className,
      )}
    >
      <canvas ref={canvasRef} className="block size-full cursor-grab" aria-hidden="true" />

      {/* The start frame from the server's HTML, until the viewer draws it (the same picture, in the same place). */}
      {poster && !state.ready && !state.failed && (
        // A plain <img> on purpose: next/image would send it through this app's image optimiser instead of the CDN.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={posterRef}
          src={poster.src}
          srcSet={poster.srcSet}
          sizes={poster.sizes}
          alt=""
          aria-hidden="true"
          fetchPriority="high"
          decoding="async"
          draggable={false}
          className="pointer-events-none absolute inset-0 size-full object-contain"
        />
      )}

      {/* Until the first frame is on screen (with no poster to show meanwhile). */}
      {!poster && !state.ready && !state.failed && frames.length > 0 && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-live="polite">
          <div className={cn("flex flex-col items-center gap-3 text-xs font-medium", light ? "text-black/55" : "text-white/70")}>
            <span
              className="size-9 animate-spin rounded-full border-2 border-current border-t-[var(--spin-accent)] opacity-80 motion-reduce:animate-none"
              aria-hidden="true"
            />
            Loading 360° view
          </div>
        </div>
      )}
      {state.failed && (
        <div className={cn("absolute inset-0 grid place-items-center p-6 text-center text-sm", light ? "text-black/60" : "text-white/70")} role="alert">
          The images of this product spin couldn&apos;t be loaded.
        </div>
      )}

      {/* Previews still loading: a thin bar along the bottom. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-0.5 transition-opacity duration-500",
          loading && state.ready ? "opacity-100" : "opacity-0",
        )}
        aria-hidden="true"
      >
        <div
          className="h-full bg-[var(--spin-accent)] transition-[width] duration-200"
          style={{ width: `${state.total ? (state.loaded / state.total) * 100 : 0}%` }}
        />
      </div>

      {/* "Drag to turn", until the first drag. */}
      {controls.hint && state.ready && frames.length > 1 && (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 flex justify-center transition-opacity duration-500",
            // Above the controls when they share the bottom edge (bottom-right ones only meet it in narrow viewers).
            settings.controlsPosition === "bottom" && "bottom-16 @md:bottom-[4.5rem]",
            settings.controlsPosition === "bottom-right" && "bottom-16 @md:bottom-[4.5rem] @xl:bottom-5",
            settings.controlsPosition === "top-right" && "bottom-5",
            state.interacted ? "opacity-0" : "opacity-100",
          )}
          aria-hidden="true"
        >
          <span
            className={cn(
              "flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur-md",
              light ? "bg-white/85 text-black/75 ring-1 ring-black/5" : "bg-black/55 text-white/90",
            )}
          >
            <Hand className="spin-hint-hand size-4" />
            Drag to turn
          </span>
        </div>
      )}

      {showControls && (
        <div
          className={cn(
            "absolute flex items-center gap-0.5 rounded-full p-1 shadow-[0_6px_24px_-8px_rgb(0_0_0/0.35)] backdrop-blur-md transition-opacity duration-300",
            light ? "bg-white/85 text-black/75 ring-1 ring-black/5" : "bg-black/50 text-white/90",
            settings.controlsPosition === "bottom" && "bottom-3 left-1/2 -translate-x-1/2 @md:bottom-4",
            settings.controlsPosition === "bottom-right" && "right-3 bottom-3 @md:right-4 @md:bottom-4",
            settings.controlsPosition === "top-right" && "top-3 right-3 @md:top-4 @md:right-4",
            !state.ready && "opacity-0",
          )}
        >
          {canPlay && (
            <ControlButton
              icon={state.playing ? Pause : Play}
              label={state.playing ? "Pause rotation" : "Play rotation"}
              onClick={() => engineRef.current?.togglePlay()}
            />
          )}
          {canZoom && (
            <>
              <ControlButton icon={ZoomOut} label="Zoom out" onClick={() => engineRef.current?.zoomBy(1 / 1.5)} disabled={state.zoom <= 1} />
              <ControlButton
                icon={ZoomIn}
                label="Zoom in"
                onClick={() => engineRef.current?.zoomBy(1.5)}
                disabled={state.zoom >= settings.maxZoom}
              />
            </>
          )}
          {controls.fullscreen && (
            <ControlButton
              icon={fullscreen === "off" ? Maximize : Minimize}
              label={fullscreen === "off" ? "Fullscreen" : "Exit fullscreen"}
              onClick={() => void toggleFullscreen()}
            />
          )}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {state.ready && state.interacted && !state.playing ? `Frame ${state.frame + 1} of ${state.total}` : ""}
      </span>
    </div>
  );
}
