import type { Metadata } from "next";
import { RequireAuth } from "@/components/auth/require-auth";
import { BrowserOnly } from "@/components/browser-only";
import { SpinEditor } from "@/components/spins/spin-editor";

export const metadata: Metadata = { title: "Product spin editor" };

function EditorSkeleton() {
  return (
    <div className="flex h-dvh flex-col" aria-busy="true">
      <div className="h-12 shrink-0 border-b" />
      <div className="flex min-h-0 flex-1">
        <div className="flex-1 animate-pulse bg-[#0e0d0c]" />
        <div className="hidden w-[22rem] shrink-0 border-l bg-sidebar md:block" />
      </div>
      <span className="sr-only">Loading the editor…</span>
    </div>
  );
}

export default function EditSpinPage({ params }: PageProps<"/spins/[spinId]/edit">) {
  return (
    <BrowserOnly fallback={<EditorSkeleton />}>
      <RequireAuth>
        <SpinEditor params={params} />
      </RequireAuth>
    </BrowserOnly>
  );
}
