"use client";

import { CircleAlert, Info, Link2, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatBytes, plural } from "@/lib/format";
import {
  checkResize,
  clampQuality,
  FRAME_COUNT_OPTIONS,
  heightForWidth,
  MAX_QUALITY,
  MIN_QUALITY,
  widthForHeight,
  type FrameShape,
  type OutputConfig,
  type Size,
} from "@/lib/spins/processing/config";
import type { Estimate, Finding, SpinPlan } from "@/lib/spins/processing/pipeline";
import { cn } from "@/lib/utils";

// The creator's output settings for one source: how many frames, whether to resize them, and
// the WebP quality. Each is set on its own; none changes the others. No presets.

export type EstimateState = { status: "pending" } | { status: "ready"; estimate: Estimate } | { status: "error"; message: string };

function Block({ title, hint, aside, children }: { title: string; hint?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {aside}
      </div>
      {hint && <p className="-mt-1.5 text-xs text-pretty text-muted-foreground">{hint}</p>}
      {children}
    </section>
  );
}

/** What was chosen: a video's length, size and frame rate, or the photos. */
export function SourceFacts({ plan }: { plan: SpinPlan }) {
  const facts: [string, string][] =
    plan.kind === "video"
      ? [
          ["Video", plan.fileName],
          ["Length", `${plan.durationSec?.toFixed(1)} s · ${formatBytes(plan.sourceBytes)}`],
          ["Resolution", `${plan.sourceWidth} × ${plan.sourceHeight} px`],
          ["Frame rate", plan.fps ? `${plan.fps} fps${plan.fpsMeasured ? "" : " (assumed)"}` : "–"],
          ["Different frames in the turn", plan.distinctFrames.toLocaleString()],
        ]
      : [
          ["Photos", `${plan.fileCount} · ${formatBytes(plan.sourceBytes)}`],
          ["Resolution", `${plan.sourceWidth} × ${plan.sourceHeight} px`],
          ["Photos used", plan.distinctFrames.toLocaleString()],
        ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-muted/40 p-3 text-xs ring-1 ring-foreground/5 sm:grid-cols-3">
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="truncate font-medium tabular-nums" title={value}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Warnings (may spoil the spin) and notes from the source check. Blocking errors never get here. */
export function FindingsList({ findings }: { findings: Finding[] }) {
  if (!findings.length) return null;
  const ordered = [...findings].sort((a, b) => (a.level === b.level ? 0 : a.level === "warning" ? -1 : 1));
  return (
    <ul className="grid gap-1.5" aria-label="What the check found">
      {ordered.map((finding) => (
        <li
          key={finding.code + finding.message}
          className={cn(
            "flex gap-2 rounded-lg px-3 py-2 text-xs text-pretty",
            finding.level === "warning" ? "bg-warning/10 text-foreground" : "bg-muted/50 text-muted-foreground",
          )}
        >
          {finding.level === "warning" ? (
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-label="Warning" />
          ) : (
            <Info className="mt-px size-3.5 shrink-0" aria-label="Note" />
          )}
          <span>{finding.message}</span>
        </li>
      ))}
    </ul>
  );
}

function FrameCountPicker({ plan, value, onChange }: { plan: SpinPlan; value: number; onChange: (count: number) => void }) {
  // Photos can't make more frames than there are photos: the options above that are left out,
  // and "all the photos" is offered. A video may be asked for more than its turn holds (a
  // warning says what it will give instead).
  const options =
    plan.kind === "images"
      ? [
          ...FRAME_COUNT_OPTIONS.filter((o) => o.count < plan.distinctFrames),
          { count: plan.distinctFrames, label: "All photos", degrees: Math.round((360 / plan.distinctFrames) * 10) / 10 },
        ]
      : FRAME_COUNT_OPTIONS;
  return (
    <div role="radiogroup" aria-label="Frame count" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {options.map((option) => {
        const selected = option.count === value;
        const short = plan.kind === "video" && option.count > plan.distinctFrames;
        return (
          <button
            key={option.count}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.count)}
            className={cn(
              "flex flex-col items-start rounded-lg px-3 py-2 text-left ring-1 transition-[background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-primary/10 ring-primary/60" : "bg-card ring-foreground/10 hover:ring-foreground/25",
            )}
          >
            <span className="text-base font-semibold tabular-nums">{option.count}</span>
            <span className="text-xs font-medium">{option.label}</span>
            <span className={cn("text-[11px] text-muted-foreground", short && "text-warning")}>
              {short ? `Turn holds ${plan.distinctFrames}` : `${option.degrees}° per frame`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Optional resizing. Off: the frames keep their own size. On: width and height are tied to the
 * frames' shape (typing one works out the other), and can't go above the native size.
 */
function ResizeField({
  native,
  resize,
  onChange,
  onInvalid,
}: {
  native: Size;
  resize: Size | null;
  onChange: (resize: Size | null) => void;
  onInvalid: (message: string | null) => void;
}) {
  const id = useId();
  const [width, setWidth] = useState(String(resize?.width ?? native.width));
  const [height, setHeight] = useState(String(resize?.height ?? native.height));
  const [error, setError] = useState<string | null>(null);

  function apply(nextWidth: number, typed: "width" | "height") {
    const check = checkResize(native, nextWidth);
    if (check.ok) {
      setError(null);
      onInvalid(null);
      onChange(check.size);
      if (typed === "width") setHeight(String(check.size.height));
      else setWidth(String(check.size.width));
    } else {
      setError(check.message);
      onInvalid(check.message);
    }
  }

  function toggle(on: boolean) {
    setError(null);
    onInvalid(null);
    if (!on) return onChange(null);
    // Start at the native size: switching on changes nothing until a size is typed.
    setWidth(String(native.width));
    setHeight(String(native.height));
    onChange({ ...native });
  }

  function restore() {
    setWidth(String(native.width));
    setHeight(String(native.height));
    setError(null);
    onInvalid(null);
    onChange({ ...native });
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`${id}-on`} className="flex-col items-start gap-0.5">
          <span>Resize frames</span>
          <span className="text-xs font-normal text-muted-foreground">
            Off keeps every frame at its own size: <span className="tabular-nums">{native.width} × {native.height} px</span>
          </span>
        </Label>
        <Switch id={`${id}-on`} checked={resize !== null} onCheckedChange={toggle} />
      </div>
      {resize && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-w`} className="text-xs">
                Width
              </Label>
              <Input
                id={`${id}-w`}
                inputMode="numeric"
                className="w-24 tabular-nums"
                value={width}
                aria-invalid={Boolean(error)}
                onChange={(e) => {
                  const text = e.target.value.replace(/\D/g, "").slice(0, 5);
                  setWidth(text);
                  const value = Number(text);
                  if (value > 0) setHeight(String(heightForWidth(native, value)));
                  apply(value, "width");
                }}
              />
            </div>
            <span className="flex h-9 items-center text-muted-foreground" title="The shape is kept: width and height change together">
              <Link2 className="size-4" aria-label="Aspect ratio locked" />
            </span>
            <div className="space-y-1">
              <Label htmlFor={`${id}-h`} className="text-xs">
                Height
              </Label>
              <Input
                id={`${id}-h`}
                inputMode="numeric"
                className="w-24 tabular-nums"
                value={height}
                aria-invalid={Boolean(error)}
                onChange={(e) => {
                  const text = e.target.value.replace(/\D/g, "").slice(0, 5);
                  setHeight(text);
                  const value = Number(text);
                  const nextWidth = value > 0 ? widthForHeight(native, value) : 0;
                  if (value > 0) setWidth(String(nextWidth));
                  apply(nextWidth, "height");
                }}
              />
            </div>
            <span className="flex h-9 items-center text-xs text-muted-foreground">px</span>
            <Button type="button" variant="ghost" size="sm" className="h-9" onClick={restore}>
              <RotateCcw aria-hidden="true" />
              Original size
            </Button>
          </div>
          {error ? (
            <p className="flex items-center gap-1.5 text-xs text-destructive" role="alert">
              <CircleAlert className="size-3.5" aria-hidden="true" />
              {error}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">The shape stays the same and frames are never made bigger than their own size.</p>
          )}
        </div>
      )}
    </div>
  );
}

function QualityField({ value, onChange }: { value: number; onChange: (quality: number) => void }) {
  const id = useId();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Slider
          id={id}
          aria-label="WebP quality"
          min={MIN_QUALITY}
          max={MAX_QUALITY}
          step={1}
          value={[value]}
          onValueChange={([v]) => onChange(clampQuality(v))}
          className="flex-1"
        />
        <Input
          aria-label="WebP quality (number)"
          inputMode="numeric"
          className="w-16 text-center tabular-nums"
          value={value}
          onChange={(e) => {
            const v = Number(e.target.value.replace(/\D/g, ""));
            if (v) onChange(clampQuality(v));
          }}
        />
      </div>
      <p className="text-xs text-pretty text-muted-foreground">
        Higher keeps more detail and makes bigger files; lower makes smaller files with softer detail. 75 to 90 suits most products.
        It applies to every frame, resized or not, and frames are encoded only once.
      </p>
    </div>
  );
}

/** The estimate, from sample frames made with exactly these settings. */
export function EstimatePanel({ plan, config, state }: { plan: SpinPlan; config: OutputConfig; state: EstimateState }) {
  const native = plan.nativeSize(config.shape);
  const estimate = state.status === "ready" ? state.estimate : null;
  const frames = estimate?.frameCount ?? Math.min(config.frameCount, plan.distinctFrames);
  const rows: [string, ReactNode][] = [
    ["Frames", <span key="f" className="tabular-nums">{frames}</span>],
    ["Source", <span key="s" className="tabular-nums">{plan.sourceWidth} × {plan.sourceHeight} px</span>],
    ["Resize", config.resize ? "On" : "Off"],
    [
      "Output size",
      <span key="o" className="tabular-nums">
        {(config.resize ?? native).width} × {(config.resize ?? native).height} px
      </span>,
    ],
    ["WebP quality", <span key="q" className="tabular-nums">{config.quality}</span>],
    ["Per frame", estimate ? `≈ ${formatBytes(estimate.perFrameBytes)}` : "…"],
  ];
  return (
    <div className="rounded-xl bg-muted/40 p-3 ring-1 ring-foreground/5" aria-live="polite">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Estimated output</h3>
        {state.status === "pending" && <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Estimating" />}
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 flex items-baseline justify-between border-t border-foreground/10 pt-2">
        <span className="text-xs text-muted-foreground">Total stored</span>
        <span className="text-lg font-semibold tabular-nums">{estimate ? `≈ ${formatBytes(estimate.totalBytes)}` : "…"}</span>
      </div>
      {state.status === "error" ? (
        <p className="mt-1.5 text-[11px] text-destructive">{state.message}</p>
      ) : (
        <p className="mt-1.5 text-[11px] text-pretty text-muted-foreground">
          {estimate
            ? `An estimate from ${estimate.samples} sample frames${estimate.perPreviewBytes ? ", previews included" : ""}${estimate.encoding === "jpeg" ? " (JPEG: this browser can't write WebP)" : ""}. `
            : "Making sample frames with these settings. "}
          This is what your account stores, not what a visitor downloads: the viewer loads the first frame, then more only as it is
          seen and turned.
        </p>
      )}
    </div>
  );
}

/** Frame count, framing, size and quality, each set on its own. */
export function OutputSettings({
  plan,
  config,
  onChange,
  onResizeInvalid,
}: {
  plan: SpinPlan;
  config: OutputConfig;
  onChange: (config: OutputConfig) => void;
  onResizeInvalid: (message: string | null) => void;
}) {
  const native = plan.nativeSize(config.shape);
  const short = plan.kind === "video" && config.frameCount > plan.distinctFrames;

  function setShape(shape: FrameShape) {
    // A new framing has its own native size: keep resizing on, at the nearest size it allows.
    let resize = config.resize;
    if (resize) {
      const next = plan.nativeSize(shape);
      const check = checkResize(next, Math.min(resize.width, next.width));
      resize = check.ok ? check.size : null;
    }
    onResizeInvalid(null);
    onChange({ ...config, shape, resize });
  }

  return (
    <div className="space-y-5">
      <Block
        title="Frame count"
        hint="More frames turn more smoothly. Visitors still start with a few frames and load more as they turn it. Angles are nominal: frames follow the measured turn."
      >
        <FrameCountPicker plan={plan} value={config.frameCount} onChange={(frameCount) => onChange({ ...config, frameCount })} />
        {short && (
          <p className="flex gap-1.5 text-xs text-pretty text-warning" role="status">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            This turn holds {plan.distinctFrames} different frames, so the spin gets {plural(plan.distinctFrames, "frame")}: frames are
            never repeated to make up {config.frameCount}. A slower turn, or a higher frame rate, gives more.
          </p>
        )}
      </Block>

      <Block title="Framing">
        <ToggleGroup type="single" variant="outline" size="sm" value={config.shape} onValueChange={(v) => v && setShape(v as FrameShape)} aria-label="Framing">
          {(
            [
              ["auto", "Fit product"],
              ["square", "Square"],
              ["original", "As filmed"],
            ] as const
          ).map(([value, label]) => (
            <ToggleGroupItem key={value} value={value} className="px-2.5 data-[state=on]:bg-primary/15 data-[state=on]:text-primary">
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">
          “Fit product” and “Square” centre and steady the product; “As filmed” keeps the whole picture.
        </p>
      </Block>

      <Block title="Size">
        <ResizeField
          key={`${config.shape}:${native.width}x${native.height}`}
          native={native}
          resize={config.resize}
          onChange={(resize) => onChange({ ...config, resize })}
          onInvalid={onResizeInvalid}
        />
      </Block>

      <Block title="WebP quality" aside={<span className="text-sm font-semibold tabular-nums">{config.quality}</span>}>
        <QualityField value={config.quality} onChange={(quality) => onChange({ ...config, quality })} />
      </Block>
    </div>
  );
}
