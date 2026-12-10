"use client";

import { CloudAlert, ExternalLink, Globe, Monitor, PackageX, Plus, Share2, Smartphone, Star } from "lucide-react";
import Link from "next/link";
import { use, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { LogoMark } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { forgetSpinLoad, loadSpin, startSpinAutosave, useSpin, useSpinSaveStatus, useSpinStore } from "@/lib/spins/api";
import { spinLink } from "@/lib/spins/share";
import { shownFrames, startIndex, viewerFrames, type Spin } from "@/lib/spins/types";
import { cn } from "@/lib/utils";
import { CreateSpinDialog } from "./create-spin-dialog";
import { FramesPanel } from "./frames-panel";
import { LookPanel, MotionPanel, SharePanel } from "./spin-settings-panels";
import { SpinViewer, type SpinViewerHandle } from "./spin-viewer";

type PanelTab = "frames" | "motion" | "look" | "share";
type Device = "desktop" | "mobile";

function Problem({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <main className="flex h-dvh flex-col items-center justify-center px-6 text-center">
      {action ? <CloudAlert className="size-8 text-muted-foreground" aria-hidden="true" /> : <PackageX className="size-8 text-muted-foreground" aria-hidden="true" />}
      <h1 className="mt-4 text-xl font-semibold">{title}</h1>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">{body}</p>
      <div className="mt-6 flex gap-2">
        {action}
        <Button asChild variant={action ? "outline" : "default"}>
          <Link href="/spins">Your product spins</Link>
        </Button>
      </div>
    </main>
  );
}

export function SpinEditor({ params }: { params: Promise<{ spinId: string }> }) {
  const { spinId } = use(params);
  const [, retry] = useReducer((n: number) => n + 1, 0);
  const load = use(loadSpin(spinId));
  const spin = useSpin(spinId);

  if (load.ok && spin) return <SpinWorkspace spin={spin} />;
  if (!load.ok && load.status !== 400 && load.status !== 404) {
    return (
      <Problem
        title="Couldn't open this product spin"
        body={load.message}
        action={
          <Button
            onClick={() => {
              forgetSpinLoad(spinId);
              retry();
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }
  return <Problem title="Product spin not found" body="It may have been deleted, or the link may be wrong." />;
}

function SaveStatus({ spinId }: { spinId: string }) {
  const status = useSpinSaveStatus((s) => s[spinId]);
  if (!status) return null;
  return (
    <span role="status" className={cn("hidden px-2 text-xs md:inline", status === "error" ? "text-destructive" : "text-muted-foreground")}>
      {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : "Not saved"}
    </span>
  );
}

function InlineTitle({ spin }: { spin: Spin }) {
  const update = useSpinStore((s) => s.update);
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    const title = draft?.trim();
    if (title && title !== spin.title) update(spin.id, { title });
    setDraft(null);
  }
  return (
    <input
      value={draft ?? spin.title}
      onFocus={() => setDraft(spin.title)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(null);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
      maxLength={120}
      aria-label="Product spin title"
      spellCheck={false}
      className="h-8 w-full min-w-0 truncate rounded-md bg-transparent px-2 text-center text-sm font-medium outline-none hover:bg-accent/60 focus:bg-input/30 focus:text-left focus:ring-2 focus:ring-ring sm:text-base"
    />
  );
}

/** A phone showing the spin at the top of a product page, as shoppers would see it. */
function PhoneFrame({ spin, children }: { spin: Spin; children: React.ReactNode }) {
  const aspect = spin.width && spin.height ? spin.width / spin.height : 4 / 3;
  return (
    <div className="flex h-full max-h-[44rem] items-center justify-center">
      <div className="relative flex aspect-[9/19] h-full flex-col overflow-hidden rounded-[2.2rem] border-[7px] border-[#2a2724] bg-white shadow-[0_24px_60px_-20px_oklch(0_0_0/0.8)]">
        <div className="absolute top-1.5 left-1/2 z-20 h-4 w-20 -translate-x-1/2 rounded-full bg-[#2a2724]" aria-hidden="true" />
        <div className="h-8 shrink-0" aria-hidden="true" />
        <div className="relative w-full shrink-0" style={{ aspectRatio: String(Math.max(aspect, 0.75)) }}>
          {children}
        </div>
        <div className="space-y-2.5 px-4 pt-4" aria-hidden="true">
          <p className="truncate text-[13px] font-semibold text-[#1a1816]">{spin.title}</p>
          <div className="h-2.5 w-16 rounded-full bg-[#e8a33c]/70" />
          <div className="h-2 w-full rounded-full bg-black/8" />
          <div className="h-2 w-5/6 rounded-full bg-black/8" />
          <div className="h-2 w-2/3 rounded-full bg-black/8" />
          <div className="mt-4 h-9 w-full rounded-lg bg-[#1a1816]" />
        </div>
      </div>
    </div>
  );
}

function SpinWorkspace({ spin }: { spin: Spin }) {
  const update = useSpinStore((s) => s.update);
  const updateSettings = useSpinStore((s) => s.updateSettings);
  const [tab, setTab] = useState<PanelTab>("frames");
  const [device, setDevice] = useState<Device>("desktop");
  const [frame, setFrame] = useState(0);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const viewerRef = useRef<SpinViewerHandle>(null);

  useEffect(() => startSpinAutosave(), []);

  const frames = useMemo(() => viewerFrames(spin), [spin.frames, spin.media]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = shownFrames(spin);
  const start = startIndex(spin);
  const published = spin.status === "published";
  const aspect = spin.width && spin.height ? spin.width / spin.height : 4 / 3;
  const atStart = shown[frame]?.id === (spin.settings.startFrameId ?? shown[0]?.id);

  function showFrame(index: number) {
    viewerRef.current?.goTo(index);
  }

  function publish() {
    if (!shown.length) return;
    update(spin.id, { status: "published" });
    setTab("share");
    toast.success("Published", {
      description: "Anyone with the link or the embed can now see it.",
      action: {
        label: "Copy link",
        onClick: () => void navigator.clipboard.writeText(spinLink(window.location.origin, spin.id)).catch(() => undefined),
      },
    });
  }

  function setStartHere() {
    const target = shown[frame];
    if (!target) return;
    updateSettings(spin.id, { startFrameId: target.id });
    toast.success(`The spin now opens at frame ${frame + 1}`);
  }

  const viewer = frames.length ? (
    <SpinViewer
      key={device}
      ref={viewerRef}
      frames={frames}
      startIndex={start}
      settings={spin.settings}
      title={spin.title}
      width={spin.width ?? 1}
      height={spin.height ?? 1}
      quality={spin.quality}
      onFrameChange={setFrame}
    />
  ) : null;

  return (
    <div className="flex h-dvh flex-col">
      <header className="grid h-12 shrink-0 grid-cols-[auto_1fr_auto] items-center gap-2 border-b bg-background px-2 sm:gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/spins" aria-label="Back to your product spins">
            <LogoMark className="size-6" />
          </Link>
        </Button>
        <div className="mx-auto w-full max-w-md min-w-0">
          <InlineTitle spin={spin} />
        </div>
        <div className="flex items-center gap-1">
          <SaveStatus spinId={spin.id} />
          <Button variant="ghost" asChild className="hidden sm:inline-flex">
            <a href={`/spins/${spin.id}`} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden="true" />
              View
            </a>
          </Button>
          {published ? (
            <Button variant="outline" onClick={() => setTab("share")}>
              <Globe className="text-success" aria-hidden="true" />
              <span className="hidden sm:inline">Published</span>
              <span className="sr-only sm:hidden">Published: share</span>
            </Button>
          ) : (
            <Button onClick={publish} disabled={!shown.length}>
              <Share2 aria-hidden="true" />
              Publish
            </Button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <section aria-label="Preview" className="relative flex h-[46dvh] shrink-0 flex-col bg-[#0e0d0c] md:h-auto md:min-w-0 md:flex-1">
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-3">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={device}
              onValueChange={(v) => v && setDevice(v as Device)}
              aria-label="Preview on"
              className="hidden md:flex"
            >
              <ToggleGroupItem value="desktop" className="data-[state=on]:bg-primary/15 data-[state=on]:text-primary">
                <Monitor aria-hidden="true" /> Desktop
              </ToggleGroupItem>
              <ToggleGroupItem value="mobile" className="data-[state=on]:bg-primary/15 data-[state=on]:text-primary">
                <Smartphone aria-hidden="true" /> Mobile
              </ToggleGroupItem>
            </ToggleGroup>
            {frames.length > 0 && (
              <div className="ml-auto flex items-center gap-2 text-xs text-white/70">
                <span className="tabular-nums" aria-live="off">
                  Frame {Math.min(frame, frames.length - 1) + 1} / {frames.length}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={setStartHere}
                  disabled={atStart}
                  className="text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-60"
                >
                  <Star className={cn(atStart && "fill-current text-primary")} aria-hidden="true" />
                  {atStart ? "Start frame" : "Start here"}
                </Button>
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center px-3 pb-3 md:px-8 md:pb-8">
            {!viewer ? (
              <div className="flex flex-col items-center text-center text-white/80">
                <p className="text-sm">This product spin has no frames yet.</p>
                <Button className="mt-4" onClick={() => setReplaceOpen(true)}>
                  <Plus aria-hidden="true" />
                  Add a video or photos
                </Button>
              </div>
            ) : device === "mobile" ? (
              <PhoneFrame spin={spin}>{viewer}</PhoneFrame>
            ) : (
              <div
                className="relative max-h-full w-full overflow-hidden rounded-lg ring-1 ring-white/10"
                style={{ aspectRatio: String(aspect), maxWidth: `min(100%, calc((100dvh - 9rem) * ${aspect}))` }}
              >
                {viewer}
              </div>
            )}
          </div>
        </section>

        <aside aria-label="Settings" className="flex min-h-0 flex-1 flex-col border-t bg-sidebar md:w-[22rem] md:flex-none md:border-t-0 md:border-l">
          <Tabs value={tab} onValueChange={(v) => setTab(v as PanelTab)} className="flex min-h-0 flex-1 flex-col gap-0">
            <TabsList className="mx-3 mt-3 grid w-auto shrink-0 grid-cols-4">
              <TabsTrigger value="frames">Frames</TabsTrigger>
              <TabsTrigger value="motion">Motion</TabsTrigger>
              <TabsTrigger value="look">Look</TabsTrigger>
              <TabsTrigger value="share">Share</TabsTrigger>
            </TabsList>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <TabsContent value="frames">
                <FramesPanel spin={spin} currentFrame={frame} onShowFrame={showFrame} onReplace={() => setReplaceOpen(true)} />
              </TabsContent>
              <TabsContent value="motion">
                <MotionPanel spin={spin} />
              </TabsContent>
              <TabsContent value="look">
                <LookPanel spin={spin} />
              </TabsContent>
              <TabsContent value="share">
                <SharePanel spin={spin} />
              </TabsContent>
            </div>
          </Tabs>
        </aside>
      </div>

      <CreateSpinDialog open={replaceOpen} onOpenChange={setReplaceOpen} spinId={spin.id} initialMethod={spin.source?.kind ?? "video"} />
    </div>
  );
}
