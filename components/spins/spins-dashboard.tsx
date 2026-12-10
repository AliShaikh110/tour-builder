"use client";

import { Clapperboard, CloudAlert, Code, Images, LoaderCircle, Plus, Rotate3d, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DashboardHeader } from "@/components/dashboard/dashboard";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { plural } from "@/lib/format";
import { fetchSpins, flushAllSpinSaves } from "@/lib/spins/api";
import type { SpinSummary } from "@/lib/spins/types";
import { CreateSpinDialog } from "./create-spin-dialog";
import { SpinCard } from "./spin-card";

const PAGE_SIZE = 24;

const STEPS = [
  { icon: Clapperboard, title: "Upload", body: "A short video of the product turning, or photos from every side." },
  { icon: Sparkles, title: "Automatic processing", body: "We find the full turn, pick sharp frames, and centre and steady the product." },
  { icon: Rotate3d, title: "Preview & customise", body: "Set the start frame, speed, direction, colours and controls." },
  { icon: Code, title: "Publish & embed", body: "Share a link, or paste the embed code into any site or shop." },
];

export function SpinsDashboard() {
  const [list, setList] = useState<{ items: SpinSummary[]; total: number; page: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [createOpen, setCreateOpen] = useState<null | "video" | "images">(null);

  useEffect(() => {
    let cancelled = false;
    flushAllSpinSaves()
      .then(() => fetchSpins(1, PAGE_SIZE))
      .then(
        (page) => {
          if (cancelled) return;
          setList({ items: page.items, total: page.total, page: 1 });
          setLoadError(null);
        },
        (error) => {
          if (!cancelled) setLoadError(errorMessage(error));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [reloads]);

  async function loadMore() {
    if (!list || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await fetchSpins(list.page + 1, PAGE_SIZE);
      const known = new Set(list.items.map((s) => s.id));
      setList({ items: [...list.items, ...next.items.filter((s) => !known.has(s.id))], total: next.total, page: next.page });
    } catch (error) {
      toast.error("Couldn't load more spins", { description: errorMessage(error) });
    } finally {
      setLoadingMore(false);
    }
  }

  function removeFromList(spinId: string) {
    setList((current) => current && { ...current, items: current.items.filter((s) => s.id !== spinId), total: current.total - 1 });
  }

  const createButtons = (
    <>
      <Button variant="outline" size="lg" onClick={() => setCreateOpen("images")}>
        <Images aria-hidden="true" />
        From photos
      </Button>
      <Button size="lg" onClick={() => setCreateOpen("video")}>
        <Plus aria-hidden="true" />
        New product spin
      </Button>
    </>
  );

  let content;
  if (!list && loadError) {
    content = (
      <section className="flex flex-col items-center py-16 text-center" role="alert">
        <CloudAlert className="size-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-semibold">Couldn&apos;t load your product spins</h1>
        <p className="mt-2 max-w-sm text-sm text-pretty text-muted-foreground">{loadError}</p>
        <Button className="mt-6" onClick={() => setReloads((n) => n + 1)}>
          Try again
        </Button>
      </section>
    );
  } else if (!list) {
    content = (
      <div aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="mt-2 h-4 w-20" />
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="aspect-[4/3.6] rounded-xl" />
          ))}
        </div>
        <span className="sr-only">Loading your product spins…</span>
      </div>
    );
  } else if (list.items.length > 0) {
    content = (
      <>
        <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Product spins</h1>
            <p className="mt-1 text-sm text-muted-foreground">{plural(list.total, "product spin")}</p>
          </div>
          <div className="flex flex-wrap gap-2">{createButtons}</div>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Product spins">
          {list.items.map((spin) => (
            <SpinCard key={spin.id} spin={spin} onDeleted={removeFromList} />
          ))}
        </ul>
        {list.items.length < list.total && (
          <div className="mt-8 flex justify-center">
            <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
              {loadingMore && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
          </div>
        )}
      </>
    );
  } else {
    content = (
      <section className="flex flex-col items-center py-8 text-center sm:py-12">
        <span className="spin-orbit relative flex size-28 items-center justify-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/25 sm:size-32">
          <Rotate3d className="size-12 sm:size-14" strokeWidth={1.4} aria-hidden="true" />
        </span>
        <h1 className="mt-8 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">Turn a product video into a 360° spin</h1>
        <p className="mt-3 max-w-lg text-sm text-pretty text-muted-foreground sm:text-base">
          Shoppers drag to turn your product and zoom in on the details. No 3D model needed: a short video from your phone is
          enough.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-2">{createButtons}</div>
        <ol className="mt-12 grid w-full max-w-4xl gap-3 text-left sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <li key={title} className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
              <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                Step {i + 1}
              </span>
              <h2 className="mt-3 font-medium">{title}</h2>
              <p className="mt-1 text-xs text-pretty text-muted-foreground">{body}</p>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <DashboardHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-12">{content}</main>
      <footer className="mx-auto w-full max-w-6xl px-4 pb-6 text-xs text-muted-foreground sm:px-6">
        Videos are processed in your browser; only the finished frames are uploaded to your account.
      </footer>
      <CreateSpinDialog
        open={createOpen !== null}
        initialMethod={createOpen ?? "video"}
        onOpenChange={(open) => !open && setCreateOpen(null)}
      />
    </div>
  );
}
