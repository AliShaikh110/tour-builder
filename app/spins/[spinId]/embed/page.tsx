import type { Metadata } from "next";
import { Suspense } from "react";
import { BrowserOnly } from "@/components/browser-only";
import { SpinEmbed, type PublicSpin } from "@/components/spins/spin-embed";
import { SpinPlayerPage } from "@/components/spins/spin-player-page";
import { API_URL } from "@/lib/api";
import { posterSources } from "@/lib/spins/delivery";
import { DEFAULT_SPIN_SETTINGS, startIndex, viewerFrames } from "@/lib/spins/types";

export const metadata: Metadata = { title: "360° product view", robots: { index: false } };

/** The blank frame shown until the spin streams in (part of the prerendered shell). */
const shell = <div className="h-dvh bg-transparent" aria-busy="true" />;

/**
 * The viewer alone, filling the frame, for `<iframe>` embeds on other sites and shops.
 *
 * The server loads the published spin and puts its start frame in the HTML as a poster image, so
 * something is on screen before any script runs and the browser doesn't ask the API for the spin.
 */
export default function SpinEmbedPage({ params }: PageProps<"/spins/[spinId]/embed">) {
  return (
    <Suspense fallback={shell}>
      <EmbedContent params={params} />
    </Suspense>
  );
}

async function loadPublicSpin(spinId: string): Promise<PublicSpin | null> {
  try {
    const response = await fetch(`${API_URL}/api/public/spins/${encodeURIComponent(spinId)}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4000),
    });
    return response.ok ? ((await response.json()) as PublicSpin) : null;
  } catch {
    return null;
  }
}

async function EmbedContent({ params }: { params: Promise<{ spinId: string }> }) {
  const { spinId } = await params;
  const spin = await loadPublicSpin(spinId);
  // Not published, missing, or the API out of reach from here: the browser tries (and explains) as before.
  if (!spin) {
    return (
      <BrowserOnly fallback={shell}>
        <SpinPlayerPage params={params} mode="embed" />
      </BrowserOnly>
    );
  }

  const settings = { ...DEFAULT_SPIN_SETTINGS, ...spin.settings };
  const frames = viewerFrames(spin);
  const start = frames[startIndex({ frames: spin.frames, settings })];
  const poster =
    start && spin.width && spin.height ? posterSources(start, { width: spin.width, height: spin.height }, spin.quality ?? 86) : null;
  return <SpinEmbed spin={spin} poster={poster} />;
}
