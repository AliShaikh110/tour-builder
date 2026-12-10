"use client";

import { LayoutGrid, PackageX, PencilLine } from "lucide-react";
import Link from "next/link";
import { use, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/lib/auth";
import { loadViewerSpin, refreshViewerSpin, useSpin } from "@/lib/spins/api";
import { startIndex, viewerFrames } from "@/lib/spins/types";
import { SpinViewer } from "./spin-viewer";

function Message({ title, body, embed }: { title: string; body: string; embed: boolean }) {
  return (
    <main className="flex h-dvh flex-col items-center justify-center bg-[#0e0d0c] px-6 text-center text-white">
      <PackageX className="size-8 text-white/60" aria-hidden="true" />
      <h1 className="mt-4 text-lg font-semibold">{title}</h1>
      <p className="mt-2 max-w-sm text-sm text-white/70">{body}</p>
      {!embed && (
        <Button asChild variant="secondary" className="mt-6">
          <Link href="/spins">Go to your product spins</Link>
        </Button>
      )}
    </main>
  );
}

/** The visitor page (`/spins/[id]`) and the bare iframe version (`/spins/[id]/embed`). */
export function SpinPlayerPage({ params, mode }: { params: Promise<{ spinId: string }>; mode: "page" | "embed" }) {
  const { spinId } = use(params);
  const embed = mode === "embed";
  const user = useCurrentUser();
  // Owners (and admins) see their spin on the page, drafts included; everyone else, and every embed, the published one.
  const load = use(loadViewerSpin(spinId, !embed && user !== null));
  const spin = useSpin(spinId);
  const frames = useMemo(() => (spin ? viewerFrames(spin) : []), [spin]);
  const refreshed = useRef(false);

  /** The frames changed after the page opened (their files are gone): load the spin again, once. */
  function reload() {
    if (refreshed.current || !load.ok) return;
    refreshed.current = true;
    void refreshViewerSpin(spinId, load.canEdit).catch(() => undefined);
  }

  if (!load.ok || !spin) {
    return (
      <Message
        title="This product spin isn't available"
        body={!load.ok && load.status === 0 ? load.message : "It may not be published yet, or the link may be wrong."}
        embed={embed}
      />
    );
  }
  if (!frames.length) return <Message title={spin.title} body="This product spin has no frames yet." embed={embed} />;

  const viewer = (
    <SpinViewer
      frames={frames}
      startIndex={startIndex(spin)}
      settings={spin.settings}
      title={spin.title}
      width={spin.width ?? 1}
      height={spin.height ?? 1}
      quality={spin.quality}
      onMissing={reload}
    />
  );
  if (embed) {
    return (
      <main className="h-dvh w-full">
        <h1 className="sr-only">{spin.title}</h1>
        {viewer}
      </main>
    );
  }

  // Text on the page follows the background's brightness (the controls' theme is a separate choice).
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(spin.settings.background.slice(i, i + 2), 16));
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 140;
  const aspect = spin.width && spin.height ? spin.width / spin.height : 4 / 3;
  return (
    <main className="flex h-dvh flex-col" style={{ background: spin.settings.background, color: light ? "#1a1816" : "#f5f3ef" }}>
      <header className="flex h-14 shrink-0 items-center gap-3 px-4 sm:px-6">
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight sm:text-lg">{spin.title}</h1>
        {load.canEdit && (
          <div className="flex gap-1">
            {spin.status === "draft" && (
              <span className="mr-2 hidden self-center rounded-full bg-current/10 px-2 py-0.5 text-xs font-medium sm:inline">
                Draft: only you can see this
              </span>
            )}
            <Button asChild variant={light ? "outline" : "secondary"} size="sm">
              <Link href={`/spins/${spin.id}/edit`}>
                <PencilLine aria-hidden="true" />
                Edit
              </Link>
            </Button>
            <Button asChild variant="ghost" size="icon-sm" aria-label="Your product spins">
              <Link href="/spins">
                <LayoutGrid aria-hidden="true" />
              </Link>
            </Button>
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center px-2 pb-4 sm:px-6 sm:pb-6">
        <div
          className="relative max-h-full w-full overflow-hidden rounded-xl"
          style={{ aspectRatio: String(aspect), maxWidth: `calc((100dvh - 5rem) * ${aspect})` }}
        >
          {viewer}
        </div>
      </div>
    </main>
  );
}
