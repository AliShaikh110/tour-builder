"use client";

import {
  ArrowLeft,
  Check,
  CircleAlert,
  Clapperboard,
  FileVideo,
  HardDrive,
  History,
  Images,
  LoaderCircle,
  TriangleAlert,
  Upload,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, errorMessage } from "@/lib/api";
import { formatBytes, plural } from "@/lib/format";
import { baseName } from "@/lib/image";
import { findMatchingSpins, getSpinCapabilities, makeSpinFrames, useSpin, type MakeFramesProgress, type SpinMatch } from "@/lib/spins/api";
import { canKeepOriginals, deleteOriginal, loadOriginal, originalInfo, saveOriginal, type OriginalInfo } from "@/lib/spins/originals";
import { configKey, DEFAULT_QUALITY, suggestedFrameCount, type OutputConfig } from "@/lib/spins/processing/config";
import { IMAGE_ACCEPT, isImageFile, isVideoFile, ProcessingCancelled, SpinInputError, VIDEO_ACCEPT } from "@/lib/spins/processing/media";
import { analyzeImages, analyzeVideo, MIN_PHOTOS, type RenderResult, type SpinPlan, type Stage } from "@/lib/spins/processing/pipeline";
import type { Spin } from "@/lib/spins/types";
import { cn } from "@/lib/utils";
import { EstimatePanel, FindingsList, OutputSettings, SourceFacts, type EstimateState } from "./spin-output-settings";

type Method = "video" | "images";
type Step = "pick" | "checking" | "configure" | "processing" | "done" | "error";

const CHECK_STAGES: { id: Stage; video: string; images: string; weight: number }[] = [
  { id: "read", video: "Reading your video", images: "Reading your photos", weight: 0.08 },
  { id: "analyze", video: "Scanning every angle", images: "Checking every photo", weight: 0.8 },
  { id: "turn", video: "Finding one full turn and counting its frames", images: "Checking the turn and duplicates", weight: 0.12 },
];

const TIPS: Record<Method, string[]> = {
  video: [
    "One slow, steady turn of 8–20 seconds: on a turntable, by hand, or walking round it.",
    "A plain, evenly lit backdrop lets us centre and steady the product.",
    "Keep the whole product in the picture all the way round.",
  ],
  images: [
    "36 to 72 photos (or more), taken at equal steps all the way round.",
    "Same distance and height for every photo, on a plain backdrop.",
    "Files named in order (IMG_1, IMG_2…) keep the turn in order.",
  ],
};

function MethodCard({
  method,
  selected,
  onSelect,
  icon: Icon,
  title,
  body,
  recommended,
}: {
  method: Method;
  selected: boolean;
  onSelect: (method: Method) => void;
  icon: LucideIcon;
  title: string;
  body: string;
  recommended?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={() => onSelect(method)}
      className={cn(
        "relative flex flex-col items-start gap-2 rounded-xl p-4 text-left ring-1 transition-[background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "bg-primary/10 ring-primary/60" : "bg-card ring-foreground/10 hover:ring-foreground/25",
      )}
    >
      <span className="flex w-full items-center gap-2">
        <span className={cn("flex size-9 items-center justify-center rounded-lg", selected ? "bg-primary text-primary-foreground" : "bg-muted")}>
          <Icon className="size-[18px]" aria-hidden="true" />
        </span>
        {recommended && (
          <Badge variant="secondary" className="ml-auto">
            Recommended
          </Badge>
        )}
      </span>
      <span className="font-medium">{title}</span>
      <span className="text-xs text-pretty text-muted-foreground">{body}</span>
    </button>
  );
}

function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}>
      <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${Math.max(2, value * 100)}%` }} />
    </div>
  );
}

/**
 * Making a product spin: pick a video (or photos), check it, choose the output (frame count,
 * size, quality), then make the frames. With `spinId`, the new frames replace that spin's
 * frames instead of making a new spin.
 */
export function CreateSpinDialog({
  open,
  onOpenChange,
  spinId,
  initialMethod = "video",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spinId?: string;
  initialMethod?: Method;
}) {
  // The flow is mounted only while open, so every opening starts afresh (and closing cancels it).
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <CreateSpinFlow onClose={() => onOpenChange(false)} spinId={spinId} initialMethod={initialMethod} />}
    </Dialog>
  );
}

interface Done {
  spin: Spin;
  result: RenderResult;
  elapsedMs: number;
  estimateBytes: number | null;
}

function CreateSpinFlow({ onClose, spinId, initialMethod }: { onClose: () => void; spinId?: string; initialMethod: Method }) {
  const router = useRouter();
  const replacing = Boolean(spinId);
  const currentSpin = useSpin(spinId ?? "");
  const [method, setMethod] = useState<Method>(initialMethod);
  const [files, setFiles] = useState<File[]>([]);
  const [title, setTitle] = useState("");
  const [step, setStep] = useState<Step>("pick");
  const [check, setCheck] = useState<{ id: Stage; fraction: number }>({ id: "read", fraction: 0 });
  const [plan, setPlan] = useState<SpinPlan | null>(null);
  const [config, setConfig] = useState<OutputConfig>({ frameCount: 72, resize: null, quality: DEFAULT_QUALITY, shape: "auto" });
  const [resizeInvalid, setResizeInvalid] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [previewsStored, setPreviewsStored] = useState<boolean | null>(null);
  const [estimate, setEstimate] = useState<{ key: string; state: EstimateState } | null>(null);
  const [matches, setMatches] = useState<{ key: string; items: SpinMatch[] } | null>(null);
  const [keepOriginal, setKeepOriginal] = useState(canKeepOriginals());
  /** The files being used are the original kept on this device (reprocessing). */
  const fromKeptRef = useRef(false);
  const [kept, setKept] = useState<OriginalInfo | null>(null);
  const [keptStatus, setKeptStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [progress, setProgress] = useState<MakeFramesProgress | null>(null);
  const [previews, setPreviews] = useState<string[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [problem, setProblem] = useState<{ message: string; tips: string[]; back: Step } | null>(null);
  const [dropping, setDropping] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const planRef = useRef<SpinPlan | null>(null);
  const previewsRef = useRef<string[]>([]);
  const titleId = useId();
  const keepId = useId();
  const confirmId = useId();

  // Whether previews are stored (storage that can't resize on delivery) changes the estimate.
  useEffect(() => {
    getSpinCapabilities().then(
      (c) => setPreviewsStored(!c.resizesOnDelivery),
      () => setPreviewsStored(true),
    );
  }, []);

  // Replacing: an original kept on this device can be used again without choosing it.
  useEffect(() => {
    if (spinId) originalInfo(spinId).then(setKept, () => setKept(null));
  }, [spinId]);

  // Closing the dialog stops any processing still going on and frees the video.
  useEffect(
    () => () => {
      abortRef.current?.abort(new ProcessingCancelled());
      planRef.current?.close();
      for (const url of previewsRef.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const key = plan ? `${configKey(config)}:${previewsStored}` : "";

  // The estimate: a moment after the settings stop changing, from sample frames. Outdated runs are cancelled.
  useEffect(() => {
    if (step !== "configure" || !plan || previewsStored === null || resizeInvalid) return;
    if (estimate?.key === key) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      plan.estimate(config, previewsStored, abort.signal).then(
        (value) => setEstimate({ key, state: { status: "ready", estimate: value } }),
        (error) => {
          if (abort.signal.aborted || error instanceof ProcessingCancelled) return;
          setEstimate({ key, state: { status: "error", message: errorMessage(error, "Couldn't estimate the size.") } });
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      abort.abort(new ProcessingCancelled());
    };
  }, [step, plan, config, previewsStored, resizeInvalid, key, estimate?.key]);

  // A spin already made from this video with these settings: offer it instead of making it again.
  const fingerprint = plan?.fingerprint ?? null;
  const matchKey = fingerprint ? `${fingerprint}:${configKey(config)}` : "";
  useEffect(() => {
    if (step !== "configure" || !fingerprint || matches?.key === matchKey) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      findMatchingSpins(fingerprint, configKey(config), abort.signal).then(
        (items) => setMatches({ key: matchKey, items }),
        () => undefined,
      );
    }, 400);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [step, fingerprint, config, matchKey, matches?.key]);

  function setPreviewList(next: string[]) {
    // Only the last few are shown: older ones are freed at once (360 frames add up).
    const keep = next.slice(-12);
    for (const url of next.slice(0, -12)) URL.revokeObjectURL(url);
    previewsRef.current = keep;
    setPreviews(keep);
  }

  function closePlan() {
    planRef.current?.close();
    planRef.current = null;
    setPlan(null);
    setEstimate(null);
    setMatches(null);
  }

  function backToPick() {
    abortRef.current?.abort(new ProcessingCancelled());
    closePlan();
    setPreviewList([]);
    setProblem(null);
    setStep("pick");
  }

  function chooseFiles(list: FileList | File[]) {
    fromKeptRef.current = false;
    const all = [...list];
    const videos = all.filter(isVideoFile);
    const images = all.filter(isImageFile);
    // Whatever was dropped decides the method.
    if (videos.length) {
      setMethod("video");
      setFiles([videos[0]]);
      if (!title) setTitle(baseName(videos[0].name));
      return [videos[0]];
    }
    if (images.length) {
      setMethod("images");
      setFiles(images);
      if (!title) setTitle("Product spin");
      return images;
    }
    if (all.length) toast.error("That isn't a video or a photo", { description: "Choose an MP4, MOV or WebM video, or JPEG, PNG or WebP photos." });
    return [];
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) chooseFiles(event.target.files);
    event.target.value = "";
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDropping(false);
    chooseFiles(event.dataTransfer.files);
  }

  function fail(error: unknown, back: Step) {
    if (error instanceof ProcessingCancelled) return;
    if (error instanceof SpinInputError) setProblem({ message: error.message, tips: error.tips, back });
    else if (error instanceof ApiError) setProblem({ message: error.message, tips: [], back });
    else {
      console.error(error);
      setProblem({ message: errorMessage(error, "Something went wrong while making the frames."), tips: ["Try again, or try another browser."], back });
    }
    setStep("error");
  }

  /** Step 1: the source check. */
  async function startCheck(chosen = files, kind = method) {
    if (!chosen.length) return inputRef.current?.click();
    closePlan();
    setConfirmed(false);
    const abort = new AbortController();
    abortRef.current = abort;
    setStep("checking");
    setCheck({ id: "read", fraction: 0 });
    try {
      const options = { signal: abort.signal, onProgress: (p: { stage: Stage; fraction: number }) => setCheck({ id: p.stage, fraction: p.fraction }) };
      const next = kind === "video" ? await analyzeVideo(chosen[0], options) : await analyzeImages(chosen, options);
      if (abort.signal.aborted) return next.close();
      planRef.current = next;
      setPlan(next);
      setConfig((c) => ({
        ...c,
        frameCount: next.kind === "video" ? suggestedFrameCount(next.distinctFrames) : next.distinctFrames,
        resize: null,
      }));
      setResizeInvalid(null);
      setStep("configure");
    } catch (error) {
      fail(error, "pick");
    }
  }

  async function reuseOriginal() {
    if (!spinId) return;
    const original = await loadOriginal(spinId);
    if (!original) {
      setKept(null);
      toast.error("The original isn't on this device any more", { description: "Choose the video or photos again." });
      return;
    }
    const chosen = chooseFiles(original.files);
    fromKeptRef.current = true;
    void startCheck(chosen, original.kind);
  }

  /** Step 2: making the frames, uploading each as it is made. */
  async function makeFrames(event?: FormEvent) {
    event?.preventDefault();
    if (!plan) return;
    const abort = new AbortController();
    abortRef.current = abort;
    setPreviewList([]);
    setProgress(null);
    setCancelling(false);
    setStep("processing");
    const started = performance.now();
    try {
      const target = spinId ? ({ kind: "replace", spinId } as const) : ({ kind: "create", title: title.trim() || "Product spin" } as const);
      const made = await makeSpinFrames(target, plan, config, {
        signal: abort.signal,
        onProgress: (p) => {
          setProgress(p);
          if (p.preview) setPreviewList([...previewsRef.current, p.preview]);
        },
      });
      const estimated = estimate?.key === key && estimate.state.status === "ready" ? estimate.state.estimate.totalBytes : null;
      setDone({ spin: made.spin, result: made.result, elapsedMs: performance.now() - started, estimateBytes: estimated });
      setStep("done");
      if (keepOriginal && fromKeptRef.current) {
        // Made again from the original kept here: it is already kept.
        setKeptStatus("saved");
      } else if (keepOriginal) {
        setKeptStatus("saving");
        saveOriginal(made.spin.id, method, files).then((ok) => setKeptStatus(ok ? "saved" : "failed"));
      } else {
        // Replaced from another source: an original kept before no longer matches the frames.
        void deleteOriginal(made.spin.id);
      }
    } catch (error) {
      if (error instanceof ProcessingCancelled || abort.signal.aborted) {
        setCancelling(false);
        setStep("configure");
        return;
      }
      fail(error, "configure");
    }
  }

  function cancelProcessing() {
    // Rendering stops, uploads are cancelled and deleted; the settings stay for another go.
    setCancelling(true);
    abortRef.current?.abort(new ProcessingCancelled());
  }

  function finish() {
    if (!done) return onClose();
    if (replacing) {
      toast.success("Frames replaced", { description: `${plural(done.result.frameCount, "frame")}, ${formatBytes(done.result.outputBytes)}.` });
      onClose();
    } else {
      onClose();
      router.push(`/spins/${done.spin.id}/edit`);
    }
  }

  const sameAsNow =
    replacing && fingerprint && currentSpin?.source?.fingerprint === fingerprint && currentSpin.source.configKey === configKey(config);
  const otherMatches = (matches?.key === matchKey ? matches.items : []).filter((m) => m.id !== spinId);
  const estimateState: EstimateState = estimate?.key === key ? estimate.state : { status: "pending" };
  const checkIndex = CHECK_STAGES.findIndex((s) => s.id === check.id);
  const checkOverall = CHECK_STAGES.reduce((sum, s, i) => sum + (i < checkIndex ? s.weight : i === checkIndex ? s.weight * check.fraction : 0), 0);
  const latest = previews[previews.length - 1];
  const fileSummary =
    method === "video" && files[0]
      ? `${files[0].name} · ${formatBytes(files[0].size)}`
      : files.length
        ? `${plural(files.length, "photo")} · ${formatBytes(files.reduce((sum, f) => sum + f.size, 0))}`
        : null;
  const busy = step === "checking" || step === "processing";

  return (
    <DialogContent
      className={cn("max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0", step === "configure" ? "sm:max-w-4xl" : "sm:max-w-2xl")}
      showCloseButton={!busy}
      // While frames are being made, only the Cancel button stops it (not a stray click or Escape).
      onEscapeKeyDown={(e) => busy && e.preventDefault()}
      onInteractOutside={(e) => busy && e.preventDefault()}
    >
      {step === "pick" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void startCheck();
          }}
        >
          <DialogHeader className="px-5 pt-5 pb-4">
            <DialogTitle className="text-lg">{replacing ? "Replace the frames" : "New 360° product spin"}</DialogTitle>
            <DialogDescription>
              {replacing
                ? "Use a new video or photos, or the same ones with other settings. The current frames stay until the new ones are saved."
                : "Upload a product video or photos from every side. We check it, then you choose how many frames, their size and quality."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 px-5 pb-5">
            {replacing && kept && (
              <button
                type="button"
                onClick={() => void reuseOriginal()}
                className="flex w-full items-center gap-3 rounded-xl bg-primary/5 p-3 text-left ring-1 ring-primary/30 outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                  <History className="size-[18px]" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">Reprocess the original on this device</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {kept.kind === "video" ? "Video" : plural(kept.files, "photo")} · {formatBytes(kept.bytes)}: change frame count, size or quality
                  </span>
                </span>
              </button>
            )}

            <div role="radiogroup" aria-label="Make it from" className="grid gap-3 sm:grid-cols-2">
              <MethodCard
                method="video"
                selected={method === "video"}
                onSelect={(m) => {
                  setMethod(m);
                  setFiles((current) => current.filter(isVideoFile).slice(0, 1));
                }}
                icon={Clapperboard}
                title="Video to spin"
                body="A video of the product turning, or of you walking round it."
                recommended
              />
              <MethodCard
                method="images"
                selected={method === "images"}
                onSelect={(m) => {
                  setMethod(m);
                  setFiles((current) => current.filter(isImageFile));
                }}
                icon={Images}
                title="Images to spin"
                body={`${MIN_PHOTOS} or more photos taken from different angles, all the way round.`}
              />
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDropping(true);
              }}
              onDragLeave={() => setDropping(false)}
              onDrop={handleDrop}
              className={cn(
                "flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-7 text-center transition-colors",
                dropping ? "border-primary bg-primary/10" : "border-foreground/20 bg-muted/30",
              )}
            >
              {fileSummary ? (
                <>
                  <span className="flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                    {method === "video" ? <FileVideo className="size-5" aria-hidden="true" /> : <Images className="size-5" aria-hidden="true" />}
                  </span>
                  <p className="max-w-full truncate text-sm font-medium">{fileSummary}</p>
                  <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={() => inputRef.current?.click()}>
                    Choose {method === "video" ? "another video" : "other photos"}
                  </Button>
                </>
              ) : (
                <>
                  <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <Upload className="size-5" aria-hidden="true" />
                  </span>
                  <p className="text-sm">
                    Drop {method === "video" ? "a video" : "photos"} here, or{" "}
                    <button
                      type="button"
                      onClick={() => inputRef.current?.click()}
                      className="font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:underline"
                    >
                      browse
                    </button>
                  </p>
                  <p className="text-xs text-muted-foreground">{method === "video" ? "MP4, MOV or WebM, up to 3 minutes" : "JPEG, PNG or WebP"}</p>
                </>
              )}
              <input
                ref={inputRef}
                type="file"
                className="hidden"
                tabIndex={-1}
                aria-hidden="true"
                accept={method === "video" ? VIDEO_ACCEPT : IMAGE_ACCEPT}
                multiple={method === "images"}
                onChange={handleInput}
              />
            </div>

            <ul className="grid gap-1.5 text-xs text-muted-foreground">
              {TIPS[method].map((tip) => (
                <li key={tip} className="flex gap-2">
                  <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                  {tip}
                </li>
              ))}
            </ul>

            {!replacing && (
              <div className="space-y-1.5">
                <Label htmlFor={titleId}>Title</Label>
                <Input id={titleId} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Ceramic mug, blue" />
              </div>
            )}
          </div>

          <DialogFooter className="m-0 rounded-b-xl px-5">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!files.length}>
              Check {method === "video" ? "video" : "photos"}
            </Button>
          </DialogFooter>
        </form>
      )}

      {step === "checking" && (
        <div className="p-5" aria-live="polite">
          <DialogHeader className="pb-4">
            <DialogTitle className="text-lg">Checking your {method === "video" ? "video" : "photos"}</DialogTitle>
            <DialogDescription>This happens in your browser; nothing is uploaded yet.</DialogDescription>
          </DialogHeader>
          <ol className="space-y-3">
            {CHECK_STAGES.map((s, i) => {
              const finished = i < checkIndex;
              const active = i === checkIndex;
              return (
                <li key={s.id} className={cn("flex items-center gap-3 text-sm", !finished && !active && "text-muted-foreground")}>
                  <span
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full",
                      finished ? "bg-success/20 text-success" : active ? "bg-primary/15 text-primary" : "bg-muted",
                    )}
                  >
                    {finished ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : active ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <span className="size-1.5 rounded-full bg-current opacity-50" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">{method === "video" ? s.video : s.images}</span>
                  {active && check.fraction > 0 && check.fraction < 1 && (
                    <span className="text-xs text-muted-foreground tabular-nums">{Math.round(check.fraction * 100)}%</span>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="mt-5">
            <ProgressBar value={checkOverall} label="Checking" />
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={backToPick}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {step === "configure" && plan && (
        <form onSubmit={makeFrames}>
          <DialogHeader className="px-5 pt-5 pb-4">
            <DialogTitle className="text-lg">Choose the output</DialogTitle>
            <DialogDescription>
              {plan.kind === "video" && plan.rotation === "detected" && `One full turn found (${plan.turnSeconds} s of video). `}
              {plan.kind === "video" && plan.rotation === "assumed" && "The whole video is taken as one turn. "}
              {plan.kind === "video"
                ? "Choose how many frames to make, their size and quality: each setting is independent."
                : "Choose how many frames to use, their size and quality: each setting is independent."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 px-5 pb-5">
            <SourceFacts plan={plan} />
            <FindingsList findings={plan.findings} />
            {plan.confirm && (
              <div className="flex gap-3 rounded-xl bg-warning/10 p-3 ring-1 ring-warning/40">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                <div className="space-y-2 text-sm">
                  <p className="font-medium">{plan.confirm.title}</p>
                  <p className="text-xs text-pretty text-muted-foreground">{plan.confirm.message}</p>
                  <Label htmlFor={confirmId} className="text-xs">
                    <Checkbox id={confirmId} checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
                    Use it anyway
                  </Label>
                </div>
              </div>
            )}

            <div className="grid gap-6 md:grid-cols-[1fr_17rem]">
              <OutputSettings plan={plan} config={config} onChange={setConfig} onResizeInvalid={setResizeInvalid} />
              <div className="space-y-3 md:sticky md:top-0 md:self-start">
                <EstimatePanel plan={plan} config={config} state={resizeInvalid ? { status: "error", message: resizeInvalid } : estimateState} />
                {canKeepOriginals() && (
                  <div className="flex gap-2.5 rounded-xl p-3 ring-1 ring-foreground/10">
                    <Checkbox id={keepId} checked={keepOriginal} onCheckedChange={(v) => setKeepOriginal(v === true)} className="mt-0.5" />
                    <Label htmlFor={keepId} className="flex-col items-start gap-1 text-xs font-normal">
                      <span className="flex items-center gap-1.5 text-sm font-medium">
                        <HardDrive className="size-3.5" aria-hidden="true" />
                        Keep the original on this device
                      </span>
                      <span className="text-pretty text-muted-foreground">
                        {formatBytes(plan.sourceBytes)} in this browser (not uploaded), to make the frames again with other settings. You can
                        delete it later; without it, reprocessing needs the {plan.kind === "video" ? "video" : "photos"} again.
                      </span>
                    </Label>
                  </div>
                )}
              </div>
            </div>

            {sameAsNow && (
              <p className="flex gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs" role="status">
                <Check className="mt-px size-3.5 shrink-0 text-primary" aria-hidden="true" />
                These settings make the same frames this spin has now. Change a setting to make different ones.
              </p>
            )}
            {!sameAsNow && otherMatches.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-xs" role="status">
                <History className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  You already made “{otherMatches[0].title}” from this {plan.kind === "video" ? "video" : "set of photos"} with these settings.
                </span>
                <Button asChild variant="link" size="sm" className="h-auto px-0">
                  <Link href={`/spins/${otherMatches[0].id}/edit`} onClick={onClose}>
                    Open it instead
                  </Link>
                </Button>
              </div>
            )}
          </div>

          <DialogFooter className="m-0 rounded-b-xl px-5">
            <Button type="button" variant="ghost" onClick={backToPick}>
              <ArrowLeft aria-hidden="true" />
              Back
            </Button>
            <Button type="submit" disabled={Boolean(resizeInvalid) || Boolean(plan.confirm && !confirmed) || Boolean(sameAsNow)}>
              {replacing ? "Replace frames" : "Create spin"}
              {estimateState.status === "ready" && ` · ${plural(estimateState.estimate.frameCount, "frame")}`}
            </Button>
          </DialogFooter>
        </form>
      )}

      {step === "processing" && (
        <div className="p-5" aria-live="polite">
          <DialogHeader className="pb-4">
            <DialogTitle className="text-lg">{cancelling ? "Cancelling…" : "Making your frames"}</DialogTitle>
            <DialogDescription>
              {cancelling
                ? "Stopping and removing the frames uploaded so far."
                : "Each frame is read from your original once, resized if you chose to, saved as WebP and uploaded straight away. Keep this tab open."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-5 sm:grid-cols-[1fr_15rem]">
            <dl className="space-y-3 text-sm">
              <div>
                <dt className="flex justify-between text-muted-foreground">
                  <span>Frames made</span>
                  <span className="tabular-nums">
                    {progress?.done ?? 0} / {progress?.total ?? "…"}
                  </span>
                </dt>
                <dd className="mt-1.5">
                  <ProgressBar value={progress?.fraction ?? 0} label="Frames made" />
                </dd>
              </div>
              <div>
                <dt className="flex justify-between text-muted-foreground">
                  <span>Uploaded</span>
                  <span className="tabular-nums">
                    {progress?.uploaded ?? 0} / {progress?.total ?? "…"} · {formatBytes(progress?.uploadedBytes ?? 0)}
                  </span>
                </dt>
                <dd className="mt-1.5">
                  <ProgressBar value={progress ? progress.uploaded / Math.max(1, progress.total) : 0} label="Uploaded" />
                </dd>
              </div>
            </dl>
            <div className="flex flex-col gap-2">
              <div className="relative grid aspect-[4/3] place-items-center overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10">
                {latest ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={latest} alt="The frame just made" className="size-full object-contain" />
                ) : (
                  <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
                )}
              </div>
              <div className="flex h-8 gap-0.5 overflow-hidden rounded-md" aria-hidden="true">
                {previews.map((url) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={url} src={url} alt="" className="h-full min-w-0 flex-1 object-cover" />
                ))}
              </div>
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={cancelProcessing} disabled={cancelling}>
              {cancelling && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              Cancel
            </Button>
          </div>
        </div>
      )}

      {step === "done" && done && (
        <div className="p-5">
          <DialogHeader className="pb-4">
            <DialogTitle className="flex items-center gap-2 text-lg">
              <span className="flex size-7 items-center justify-center rounded-full bg-success/20 text-success">
                <Check className="size-4" aria-hidden="true" />
              </span>
              {replacing ? "New frames saved" : "Your product spin is ready"}
            </DialogTitle>
            <DialogDescription>{replacing ? "The spin now uses the new frames." : "Preview it, fine-tune it, then publish and embed it."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-5 sm:grid-cols-[1fr_13rem]">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {(
                [
                  ["Frames", done.result.frameCount.toLocaleString()],
                  ["Frame size", `${done.result.width} × ${done.result.height} px`],
                  ["WebP quality", String(done.result.report.config?.quality ?? config.quality)],
                  ["Stored", formatBytes(done.result.outputBytes)],
                  ["Per frame", `≈ ${formatBytes(done.result.outputBytes / Math.max(1, done.result.frameCount))}`],
                  ...(done.estimateBytes ? ([["Estimated", `≈ ${formatBytes(done.estimateBytes)}`]] as [string, string][]) : []),
                  ["Checking", `${(plan?.analysisMs ?? 0) / 1000 > 0 ? ((plan?.analysisMs ?? 0) / 1000).toFixed(1) : "–"} s`],
                  ["Making and uploading", `${(done.elapsedMs / 1000).toFixed(1)} s`],
                  ...(done.result.report.encoding === "jpeg" ? ([["Format", "JPEG (this browser can't write WebP)"]] as [string, string][]) : []),
                  [
                    "Original",
                    keepOriginal
                      ? keptStatus === "saving"
                        ? "Keeping it on this device…"
                        : keptStatus === "saved"
                          ? "Kept on this device"
                          : "Couldn't be kept (not enough space?)"
                      : "Not kept",
                  ],
                ] as [string, string][]
              ).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="relative grid aspect-square place-items-center overflow-hidden rounded-xl bg-muted ring-1 ring-foreground/10">
              {latest && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={latest} alt="One of the new frames" className="size-full object-contain" />
              )}
            </div>
          </div>
          {(done.result.report.findings ?? []).some((f) => f.code === "repeated-frames" || f.code === "blurry") && (
            <div className="mt-4">
              <FindingsList findings={(done.result.report.findings ?? []).filter((f) => f.code === "repeated-frames" || f.code === "blurry")} />
            </div>
          )}
          <DialogFooter className="m-0 mt-5 -mx-5 -mb-5 px-5">
            <Button onClick={finish}>{replacing ? "Done" : "Preview and publish"}</Button>
          </DialogFooter>
        </div>
      )}

      {step === "error" && problem && (
        <div className="p-5" role="alert">
          <div className="flex gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/15 text-destructive">
              <CircleAlert className="size-5" aria-hidden="true" />
            </span>
            <DialogHeader>
              <DialogTitle className="text-lg">{problem.message}</DialogTitle>
              <DialogDescription>
                {problem.tips.length ? "How to get a good result:" : replacing ? "The spin keeps its current frames. You can try again." : "Nothing was saved. You can try again."}
              </DialogDescription>
              {problem.tips.length > 0 && (
                <ul className="mt-1 grid gap-1.5 text-sm">
                  {problem.tips.map((tip) => (
                    <li key={tip} className="flex gap-2">
                      <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                      {tip}
                    </li>
                  ))}
                </ul>
              )}
            </DialogHeader>
          </div>
          <DialogFooter className="m-0 mt-5 -mx-5 -mb-5 px-5">
            <Button
              variant="ghost"
              onClick={() => {
                setProblem(null);
                if (problem.back === "configure" && plan) setStep("configure");
                else backToPick();
              }}
            >
              Back
            </Button>
            <Button
              onClick={() => {
                backToPick();
                setFiles([]);
                requestAnimationFrame(() => inputRef.current?.click());
              }}
            >
              Choose another file
            </Button>
          </DialogFooter>
        </div>
      )}
    </DialogContent>
  );
}
