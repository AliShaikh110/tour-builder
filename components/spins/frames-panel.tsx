"use client";

import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowLeftRight,
  CircleCheck,
  Clapperboard,
  Eye,
  EyeOff,
  HardDrive,
  Images,
  Replace,
  RotateCcw,
  Star,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { formatBytes, plural } from "@/lib/format";
import { useSpinStore } from "@/lib/spins/api";
import { smallFrameUrl } from "@/lib/spins/delivery";
import { deleteOriginal, ORIGINAL_CHANGED, originalInfo, type OriginalInfo } from "@/lib/spins/originals";
import { shownFrames, type Spin, type SpinFrame, type SpinSource } from "@/lib/spins/types";
import { cn } from "@/lib/utils";

function Finding({ ok, icon, children }: { ok: boolean; icon?: LucideIcon; children: React.ReactNode }) {
  const Icon = icon ?? (ok ? CircleCheck : TriangleAlert);
  return (
    <li className="flex gap-2">
      <Icon className={cn("mt-px size-3.5 shrink-0", ok ? "text-success" : "text-warning")} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

/** What the frames were made from, and what the automatic processing did. */
/** The video or photos kept on this device for reprocessing, with a way to delete them. */
function OriginalOnDevice({ spinId, kind, onReprocess }: { spinId: string; kind: SpinSource["kind"]; onReprocess: () => void }) {
  const [info, setInfo] = useState<OriginalInfo | null>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () => void originalInfo(spinId).then((value) => live && setInfo(value), () => undefined);
    const changed = (event: Event) => (event as CustomEvent<string>).detail === spinId && read();
    read();
    window.addEventListener(ORIGINAL_CHANGED, changed);
    return () => {
      live = false;
      window.removeEventListener(ORIGINAL_CHANGED, changed);
    };
  }, [spinId]);
  const what = kind === "video" ? "video" : "photos";
  return (
    <div className="mt-3 flex items-center gap-2 border-t border-foreground/10 pt-3 text-xs">
      <HardDrive className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-pretty text-muted-foreground">
        {info ? (
          <>
            Original {what} kept on this device ({formatBytes(info.bytes)}), for making the frames again.
          </>
        ) : (
          <>Original {what} not kept on this device: making the frames again needs the {what} again.</>
        )}
      </span>
      {info && (
        <>
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={onReprocess}>
            Reprocess
          </Button>
          <Button variant="ghost" size="sm" className="h-7 px-2 text-destructive hover:text-destructive" onClick={() => setConfirming(true)}>
            Delete
          </Button>
          <AlertDialog open={confirming} onOpenChange={setConfirming}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete the original {what} from this device?</AlertDialogTitle>
                <AlertDialogDescription>
                  The spin and its frames stay as they are. Without the original, changing the frame count, size or quality means
                  choosing the {what} again.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    void deleteOriginal(spinId);
                    toast.success(`Original ${what} deleted from this device`);
                  }}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}

function SourceReport({
  spin,
  frameCount,
  onReplace,
}: {
  spin: Spin;
  frameCount: number;
  onReplace: () => void;
}) {
  const source = spin.source;
  if (!source) return null;
  const video = source.kind === "video";
  const findings = source.findings ?? (source.warnings ?? []).map((message) => ({ level: "warning" as const, code: "", message }));
  const extraWarnings = findings.filter((f) => f.level === "warning" && !/whole turn|join up/.test(f.message)).map((f) => f.message);
  const config = source.config;
  return (
    <div className="rounded-lg bg-muted/40 p-3 ring-1 ring-foreground/10">
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background ring-1 ring-foreground/10">
          {video ? <Clapperboard className="size-4" aria-hidden="true" /> : <Images className="size-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={source.fileName}>
            {video ? source.fileName ?? "Video" : plural(source.fileCount ?? frameCount, "photo")}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {video && source.durationSec ? `${source.durationSec} s video · ` : ""}
            {source.sourceWidth && source.sourceHeight ? `${source.sourceWidth}×${source.sourceHeight}` : ""}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onReplace} className="-mt-0.5 -mr-1">
          <Replace aria-hidden="true" />
          Replace
        </Button>
      </div>
      <ul className="mt-3 grid gap-1.5 text-xs text-pretty">
        {source.rotation === "detected" && (
          <Finding ok>Full turn found{source.turnSeconds ? ` (${source.turnSeconds} s of the video)` : ""}, ends joined seamlessly</Finding>
        )}
        {source.rotation === "assumed" && <Finding ok>{video ? "Whole video used as one turn" : "Photos used as one full turn"}</Finding>}
        {source.rotation === "incomplete" && <Finding ok={false}>Not a complete turn: the last and first frames may not join up</Finding>}
        {source.centered ? (
          <Finding ok>Product centred{source.stabilized ? " and steadied" : ""}, every frame the same size</Finding>
        ) : (
          <Finding ok={false}>Framing kept as filmed (the product couldn&apos;t be picked out from the backdrop)</Finding>
        )}
        {(source.sharperPicked ?? 0) > 0 && <Finding ok>{plural(source.sharperPicked!, "blurry frame")} swapped for a sharper one</Finding>}
        {(source.duplicatesRemoved ?? 0) > 0 && <Finding ok>{plural(source.duplicatesRemoved!, "duplicate frame")} removed</Finding>}
        {(source.blurryFrames ?? 0) > 0 && (
          <Finding ok={false}>{plural(source.blurryFrames!, "frame")} softer than the rest (marked with a dot)</Finding>
        )}
        {source.reversed && <Finding ok>Frame order flipped so dragging follows the finger</Finding>}
        <Finding ok>
          {config
            ? `${plural(config.frameCount, "frame")} asked for, ${spin.width} × ${spin.height} px (${config.resize ? "resized" : "own size"}), ${
                source.encoding === "jpeg" ? "JPEG" : "WebP"
              } quality ${config.quality}`
            : "Optimised for the web (WebP, with quick-loading previews)"}
        </Finding>
        {extraWarnings.map((warning) => (
          <Finding key={warning} ok={false}>
            {warning}
          </Finding>
        ))}
      </ul>
      {spin.storageBytes !== null && (
        <p className="mt-3 text-xs text-muted-foreground tabular-nums">
          Stored: {formatBytes(spin.storageBytes)}
          {source.processingMs ? ` · made in ${(source.processingMs / 1000).toFixed(1)} s` : ""}
        </p>
      )}
      <OriginalOnDevice spinId={spin.id} kind={source.kind} onReprocess={onReplace} />
    </div>
  );
}

function FrameTile({
  frame,
  url,
  number,
  aspect,
  selected,
  current,
  start,
  onSelect,
}: {
  frame: SpinFrame;
  url: string | undefined;
  number: number | null;
  aspect: number;
  selected: boolean;
  current: boolean;
  start: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: frame.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn("relative", isDragging && "z-10")}>
      <button
        type="button"
        {...attributes}
        {...listeners}
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`Frame ${number ?? "(hidden)"}${start ? ", start frame" : ""}${frame.excluded ? ", hidden" : ""}${frame.blurry ? ", soft" : ""}`}
        className={cn(
          "relative block w-full overflow-hidden rounded-md bg-muted ring-1 transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected ? "ring-2 ring-primary" : current ? "ring-primary/50" : "ring-foreground/10 hover:ring-foreground/30",
          isDragging && "shadow-[0_12px_32px_-8px_oklch(0_0_0/0.7)]",
        )}
        style={{ aspectRatio: String(aspect) }}
      >
        {url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" draggable={false} loading="lazy" className={cn("size-full object-cover", frame.excluded && "opacity-30 grayscale")} />
        )}
        <span className="absolute bottom-0.5 left-0.5 rounded bg-background/80 px-1 text-[10px] leading-4 font-medium tabular-nums backdrop-blur-sm">
          {number ?? "–"}
        </span>
        {start && (
          <span className="absolute top-0.5 left-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Star className="size-2.5 fill-current" aria-hidden="true" />
          </span>
        )}
        {frame.excluded && <EyeOff className="absolute top-1/2 left-1/2 size-4 -translate-1/2 text-foreground" aria-hidden="true" />}
        {frame.blurry && !frame.excluded && <span className="absolute top-1 right-1 size-2 rounded-full bg-warning ring-2 ring-background/70" />}
      </button>
    </li>
  );
}

export function FramesPanel({
  spin,
  currentFrame,
  onShowFrame,
  onReplace,
}: {
  spin: Spin;
  /** The shown frame on screen in the preview (index among shown frames). */
  currentFrame: number;
  onShowFrame: (shownIndex: number) => void;
  onReplace: () => void;
}) {
  const update = useSpinStore((s) => s.update);
  const updateSettings = useSpinStore((s) => s.updateSettings);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const shown = shownFrames(spin);
  const shownIndex = new Map(shown.map((f, i) => [f.id, i]));
  const startId = spin.settings.startFrameId ?? shown[0]?.id ?? null;
  const currentId = shown[currentFrame]?.id;
  const selected = spin.frames.find((f) => f.id === selectedId) ?? null;
  const hiddenCount = spin.frames.length - shown.length;
  const aspect = spin.width && spin.height ? spin.width / spin.height : 4 / 3;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = spin.frames.findIndex((f) => f.id === active.id);
    const to = spin.frames.findIndex((f) => f.id === over.id);
    if (from >= 0 && to >= 0) update(spin.id, { frames: arrayMove(spin.frames, from, to) });
  }

  function select(frame: SpinFrame) {
    setSelectedId(frame.id);
    const index = shownIndex.get(frame.id);
    if (index !== undefined) onShowFrame(index);
  }

  function setStart(frame: SpinFrame) {
    updateSettings(spin.id, { startFrameId: frame.id });
    const index = shownIndex.get(frame.id);
    if (index !== undefined) onShowFrame(index);
    toast.success(`The spin now opens at frame ${(index ?? 0) + 1}`);
  }

  function toggleHidden(frame: SpinFrame) {
    if (!frame.excluded && shown.length <= 2) {
      toast.error("A spin needs at least two frames");
      return;
    }
    update(spin.id, (current) => ({
      frames: current.frames.map((f) => (f.id === frame.id ? { ...f, excluded: !f.excluded } : f)),
      // The start frame must be one that is shown.
      settings: !frame.excluded && current.settings.startFrameId === frame.id ? { ...current.settings, startFrameId: null } : current.settings,
    }));
  }

  function reverse() {
    if (spin.frames.length < 3) return;
    const [first, ...rest] = spin.frames;
    update(spin.id, { frames: [first, ...rest.reverse()] });
    toast.success("Frame order reversed", { description: "Dragging now turns the product the other way." });
  }

  function showAll() {
    update(spin.id, { frames: spin.frames.map((f) => (f.excluded ? { ...f, excluded: false } : f)) });
  }

  return (
    <div className="space-y-4 p-4">
      <SourceReport spin={spin} frameCount={spin.frames.length} onReplace={onReplace} />

      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Frames</h3>
          <span className="text-xs text-muted-foreground tabular-nums">
            {hiddenCount ? `${shown.length} of ${spin.frames.length} shown` : plural(spin.frames.length, "frame")}
          </span>
        </div>
        <p className="mt-1 text-xs text-pretty text-muted-foreground">Drag to reorder. Pick a frame to set it as the start or hide it.</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button variant="secondary" size="sm" onClick={reverse} disabled={spin.frames.length < 3}>
            <ArrowLeftRight aria-hidden="true" />
            Reverse order
          </Button>
          {hiddenCount > 0 && (
            <Button variant="secondary" size="sm" onClick={showAll}>
              <RotateCcw aria-hidden="true" />
              Show all frames
            </Button>
          )}
        </div>
      </div>

      {selected && (
        <div className="flex items-center gap-1.5 rounded-lg bg-primary/8 p-2 ring-1 ring-primary/25" role="group" aria-label="Selected frame">
          <span className="min-w-0 flex-1 pl-1 text-xs font-medium tabular-nums">
            {shownIndex.has(selected.id) ? `Frame ${shownIndex.get(selected.id)! + 1}` : "Hidden frame"}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setStart(selected)} disabled={selected.excluded || startId === selected.id}>
            <Star aria-hidden="true" />
            {startId === selected.id ? "Start frame" : "Set as start"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => toggleHidden(selected)}>
            {selected.excluded ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
            {selected.excluded ? "Show" : "Hide"}
          </Button>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={spin.frames.map((f) => f.id)} strategy={rectSortingStrategy}>
          <ul className="grid grid-cols-4 gap-1.5" aria-label="Frames in order">
            {spin.frames.map((frame) => (
              <FrameTile
                key={frame.id}
                frame={frame}
                url={spin.media[frame.mediaKey] && smallFrameUrl(spin.media[frame.mediaKey], frame.thumbKey && spin.media[frame.thumbKey], spin.quality)}
                number={shownIndex.has(frame.id) ? shownIndex.get(frame.id)! + 1 : null}
                aspect={aspect}
                selected={frame.id === selectedId}
                current={frame.id === currentId}
                start={frame.id === startId}
                onSelect={() => select(frame)}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
    </div>
  );
}
