import type { Metadata } from "next";
import { BrowserOnly } from "@/components/browser-only";
import { SpinPlayerPage } from "@/components/spins/spin-player-page";

export const metadata: Metadata = { title: "360° product view" };

export default function SpinPage({ params }: PageProps<"/spins/[spinId]">) {
  return (
    <BrowserOnly fallback={<div className="h-dvh animate-pulse bg-[#0e0d0c]" aria-busy="true" />}>
      <SpinPlayerPage params={params} mode="page" />
    </BrowserOnly>
  );
}
