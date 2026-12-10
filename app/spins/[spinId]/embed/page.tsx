import type { Metadata } from "next";
import { BrowserOnly } from "@/components/browser-only";
import { SpinPlayerPage } from "@/components/spins/spin-player-page";

export const metadata: Metadata = { title: "360° product view", robots: { index: false } };

/** The viewer alone, filling the frame, for `<iframe>` embeds on other sites and shops. */
export default function SpinEmbedPage({ params }: PageProps<"/spins/[spinId]/embed">) {
  return (
    <BrowserOnly fallback={<div className="h-dvh bg-transparent" aria-busy="true" />}>
      <SpinPlayerPage params={params} mode="embed" />
    </BrowserOnly>
  );
}
