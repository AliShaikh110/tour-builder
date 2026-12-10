"use client";

import { useMemo, useRef, useState } from "react";
import { API_URL } from "@/lib/api";
import type { PosterSources } from "@/lib/spins/delivery";
import { DEFAULT_SPIN_SETTINGS, startIndex, viewerFrames, type Spin, type SpinSettings } from "@/lib/spins/types";
import { SpinViewer } from "./spin-viewer";

/** The parts of the public spin (GET /api/public/spins/:id) the embed shows. */
export type PublicSpin = Pick<Spin, "id" | "title" | "width" | "height" | "frames" | "media"> & {
  settings?: Partial<SpinSettings>;
  quality?: number;
};

function withDefaults(spin: PublicSpin) {
  const settings: SpinSettings = {
    ...DEFAULT_SPIN_SETTINGS,
    ...spin.settings,
    controls: { ...DEFAULT_SPIN_SETTINGS.controls, ...spin.settings?.controls },
  };
  return { ...spin, settings, quality: spin.quality ?? 86 };
}

/**
 * The bare viewer for `<iframe>` embeds, from the spin the server already loaded (no request for
 * it from the browser) with the start frame in the HTML as a poster. Starts at once: the host
 * page's lazy <iframe> already waited until it was near the screen.
 */
export function SpinEmbed({ spin: initial, poster }: { spin: PublicSpin; poster: PosterSources | null }) {
  const [spin, setSpin] = useState(() => withDefaults(initial));
  const frames = useMemo(() => viewerFrames(spin), [spin]);
  const refreshed = useRef(false);
  /** The spin was loaded again: the poster from the server's HTML is of its old frames. */
  const [stale, setStale] = useState(false);

  /** The frames changed after the page opened (their files are gone): load the spin again, once. */
  function reload() {
    if (refreshed.current) return;
    refreshed.current = true;
    void fetch(`${API_URL}/api/public/spins/${encodeURIComponent(spin.id)}`)
      .then((response) => (response.ok ? (response.json() as Promise<PublicSpin>) : null))
      .then((fresh) => {
        if (!fresh) return;
        setStale(true);
        setSpin(withDefaults(fresh));
      })
      .catch(() => undefined);
  }

  return (
    <main className="h-dvh w-full">
      <h1 className="sr-only">{spin.title}</h1>
      <SpinViewer
        frames={frames}
        startIndex={startIndex(spin)}
        settings={spin.settings}
        title={spin.title}
        width={spin.width ?? 1}
        height={spin.height ?? 1}
        quality={spin.quality}
        onMissing={reload}
        // A refreshed spin has other frames: its old poster no longer matches.
        poster={stale ? null : poster}
        eager
      />
    </main>
  );
}
