"use client";

import { CloudAlert, FileUp, LoaderCircle, LogOut, Plus, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CreateTourWizard } from "@/components/wizard/create-tour-wizard";
import { ApiError, errorMessage } from "@/lib/api";
import { useAuthStore } from "@/lib/auth";
import { CATEGORIES, CATEGORY_LABELS } from "@/lib/constants";
import { flushAllSaves } from "@/lib/autosave";
import { buildDemoTour, DEMO_TOUR_INFO } from "@/lib/demo-tour";
import { importTour, TourFileError } from "@/lib/export";
import { plural } from "@/lib/format";
import { baseName } from "@/lib/image";
import { putMedia } from "@/lib/media-db";
import { createFilledTour, fetchTours, type CategoryCounts, type TourSummary } from "@/lib/tours-api";
import type { TourCategory } from "@/lib/types";
import { cn } from "@/lib/utils";
import { GlobeArt } from "./globe-art";
import { ServiceNav } from "./service-nav";
import { TourCard } from "./tour-card";

const PAGE_SIZE = 24;

export function DashboardHeader() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  return (
    <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-5">
          <Logo />
          {user && <ServiceNav className="hidden sm:flex" />}
        </div>
        {user && (
          <div className="flex min-w-0 items-center gap-2">
            {user.role === "admin" && <Badge variant="secondary">Admin</Badge>}
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">{user.email}</span>
            <Button variant="ghost" size="sm" onClick={logout}>
              <LogOut aria-hidden="true" />
              Log out
            </Button>
          </div>
        )}
      </div>
      {user && (
        <div className="flex justify-center border-t px-4 py-1.5 sm:hidden">
          <ServiceNav />
        </div>
      )}
    </header>
  );
}

interface TourList {
  /** The category these items were loaded for (null: all of them). */
  category: TourCategory | null;
  items: TourSummary[];
  total: number;
  page: number;
  /** All your tours by category, whatever the filter. */
  categories: CategoryCounts;
}

/** Chips to show only one category of tours, each with its count. */
function CategoryFilter({
  counts,
  value,
  onChange,
}: {
  counts: CategoryCounts;
  value: TourCategory | null;
  onChange: (category: TourCategory | null) => void;
}) {
  const all = Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0);
  const used = CATEGORIES.filter((c) => counts[c.id] || c.id === value);
  const chip =
    "h-8 gap-1.5 rounded-full px-3 data-[state=on]:border-primary data-[state=on]:bg-primary/15 data-[state=on]:text-foreground";
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      value={value ?? "all"}
      // Clicking the chip that is already on would clear it; keep it on instead.
      onValueChange={(next) => next && onChange(next === "all" ? null : (next as TourCategory))}
      aria-label="Filter tours by category"
      className="mb-6 w-full flex-wrap"
    >
      <ToggleGroupItem value="all" className={chip}>
        All <span className="text-muted-foreground tabular-nums">{all}</span>
      </ToggleGroupItem>
      {used.map((c) => (
        <ToggleGroupItem key={c.id} value={c.id} className={chip}>
          {c.label} <span className="text-muted-foreground tabular-nums">{counts[c.id] ?? 0}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function Dashboard() {
  const router = useRouter();
  const [list, setList] = useState<TourList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [filter, setFilter] = useState<TourCategory | null>(null);
  const [demoProgress, setDemoProgress] = useState<{ done: number; total: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);

  // Load the first page each time the dashboard is shown, after any edits
  // still being saved, so the cards are up to date.
  useEffect(() => {
    let cancelled = false;
    flushAllSaves()
      .then(() => fetchTours(1, PAGE_SIZE, filter ?? undefined))
      .then(
        (page) => {
          if (cancelled) return;
          setList({ category: filter, items: page.items, total: page.total, page: 1, categories: page.categories });
          setLoadError(null);
        },
        (error) => {
          if (cancelled) return;
          if (!list) return setLoadError(errorMessage(error));
          // Keep showing the tours already loaded, and the filter they were loaded for.
          toast.error("Couldn't load your tours", { description: errorMessage(error) });
          setFilter(list.category);
        },
      );
    return () => {
      cancelled = true;
    };
    // `list` is only read when a load fails, so a new list doesn't trigger another load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloads, filter]);

  const reload = () => setReloads((n) => n + 1);

  async function loadMore() {
    if (!list || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await fetchTours(list.page + 1, PAGE_SIZE, list.category ?? undefined);
      const known = new Set(list.items.map((t) => t.id));
      setList({
        ...list,
        items: [...list.items, ...next.items.filter((t) => !known.has(t.id))],
        total: next.total,
        page: next.page,
        categories: next.categories,
      });
    } catch (error) {
      toast.error("Couldn't load more tours", { description: errorMessage(error) });
    } finally {
      setLoadingMore(false);
    }
  }

  function removeFromList(tourId: string) {
    setList((current) => {
      if (!current) return current;
      const removed = current.items.find((t) => t.id === tourId);
      const categories = { ...current.categories };
      if (removed && categories[removed.category]) categories[removed.category]! -= 1;
      return { ...current, items: current.items.filter((t) => t.id !== tourId), total: current.total - 1, categories };
    });
  }

  async function startDemo() {
    if (demoProgress) return;
    setDemoProgress({ done: 0, total: 3 });
    const toastId = toast.loading("Downloading demo panoramas…");
    try {
      const tour = await createFilledTour(DEMO_TOUR_INFO, (tourId) =>
        buildDemoTour(tourId, (done, total) => {
          setDemoProgress({ done, total });
          toast.loading(`Downloading demo panoramas… ${done}/${total}`, { id: toastId });
        }),
      );
      toast.success("Demo tour ready", { id: toastId, description: tour.title });
      router.push(`/tours/${tour.id}/edit`);
    } catch (error) {
      toast.error("Couldn't create the demo tour", {
        id: toastId,
        description: error instanceof ApiError ? error.message : "Check your internet connection and try again.",
      });
    } finally {
      setDemoProgress(null);
    }
  }

  async function handleImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || importing) return;
    setImporting(true);
    const toastId = toast.loading(`Importing ${file.name}…`);
    try {
      // The tour is created first (named after the file), so its photos can be uploaded into it.
      const tour = await createFilledTour({ title: baseName(file.name), category: "other" }, (tourId) =>
        importTour(file, { writeMedia: (blob) => putMedia(tourId, blob) }),
      );
      toast.success(`Imported “${tour.title}”`, {
        id: toastId,
        description: plural(tour.sceneOrder.length, "scene"),
        action: { label: "Open", onClick: () => router.push(`/tours/${tour.id}/edit`) },
      });
      reload();
    } catch (error) {
      toast.error("Couldn't import that file", {
        id: toastId,
        description: error instanceof TourFileError || error instanceof ApiError ? error.message : "Something went wrong while reading it. Try again.",
      });
    } finally {
      setImporting(false);
    }
  }

  const actions = (
    <>
      <Button variant="ghost" size="lg" onClick={() => importInput.current?.click()} disabled={importing}>
        {importing ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <FileUp aria-hidden="true" />
        )}
        {importing ? "Importing…" : "Import tour"}
      </Button>
      <Button variant="outline" size="lg" onClick={startDemo} disabled={demoProgress !== null}>
        {demoProgress ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <Sparkles aria-hidden="true" />
        )}
        {demoProgress
          ? `Downloading ${demoProgress.done}/${demoProgress.total}`
          : "Start from demo tour"}
      </Button>
      <Button size="lg" onClick={() => setWizardOpen(true)}>
        <Plus aria-hidden="true" />
        Create
      </Button>
    </>
  );

  // Every tour you have, whatever the filter. Older backends send no counts; then the page total is all we know.
  const counted = list ? Object.values(list.categories).reduce((sum, n) => sum + (n ?? 0), 0) : 0;
  const allTours = list ? (Object.keys(list.categories).length ? counted : list.total) : 0;
  // Filtering is only useful with tours in two or more categories (or to get back to all of them).
  const showFilter = !!list && (Object.values(list.categories).filter(Boolean).length > 1 || filter !== null);
  const loadingFilter = !!list && list.category !== filter;

  let content;
  if (!list && loadError) {
    content = (
      <section className="flex flex-col items-center py-16 text-center" role="alert">
        <CloudAlert className="size-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-semibold">Couldn&apos;t load your tours</h1>
        <p className="mt-2 max-w-sm text-sm text-pretty text-muted-foreground">{loadError}</p>
        <Button className="mt-6" onClick={reload}>
          Try again
        </Button>
      </section>
    );
  } else if (!list) {
    content = (
      <div aria-busy="true">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="mt-2 h-4 w-16" />
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="aspect-[16/11] rounded-xl" />
          ))}
        </div>
        <span className="sr-only">Loading your tours…</span>
      </div>
    );
  } else if (allTours > 0 || list.items.length > 0) {
    content = (
      <>
        <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Your tours</h1>
            <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
              {list.category
                ? `${plural(list.total, "tour")} in ${CATEGORY_LABELS[list.category]}`
                : plural(allTours, "tour")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
        {showFilter && <CategoryFilter counts={list.categories} value={filter} onChange={setFilter} />}
        {list.items.length > 0 ? (
          <ul
            className={cn(
              "grid gap-4 transition-opacity duration-150 sm:grid-cols-2 lg:grid-cols-3",
              loadingFilter && "opacity-60",
            )}
            aria-label="Tours"
            aria-busy={loadingFilter}
          >
            {list.items.map((tour) => (
              <TourCard key={tour.id} tour={tour} onDeleted={removeFromList} />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center rounded-xl border border-dashed py-12 text-center">
            <p className="text-sm text-muted-foreground">
              No tours in {list.category ? CATEGORY_LABELS[list.category] : "this category"} yet.
            </p>
            <Button variant="outline" className="mt-4" onClick={() => setFilter(null)}>
              Show all tours
            </Button>
          </div>
        )}
        {list.items.length > 0 && list.items.length < list.total && (
          <div className="mt-8 flex justify-center">
            <Button variant="outline" onClick={loadMore} disabled={loadingMore}>
              {loadingMore && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {loadingMore ? "Loading…" : "Load more tours"}
            </Button>
          </div>
        )}
      </>
    );
  } else {
    content = (
      <section className="flex flex-col items-center py-10 text-center sm:py-16">
        <GlobeArt className="size-36 text-foreground sm:size-44" />
        <h1 className="mt-8 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          Build your first virtual tour
        </h1>
        <p className="mt-3 max-w-md text-sm text-pretty text-muted-foreground sm:text-base">
          Upload 360° photos, link them with hotspots, and share a tour visitors can walk
          through. Or open the demo to see one finished.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-2">{actions}</div>
      </section>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <DashboardHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-12">{content}</main>
      <footer className="mx-auto w-full max-w-6xl px-4 pb-6 text-xs text-muted-foreground sm:px-6">
        Tours, photos and settings are saved to your account.
      </footer>
      <CreateTourWizard open={wizardOpen} onOpenChange={setWizardOpen} />
      <input
        ref={importInput}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleImport}
      />
    </div>
  );
}
