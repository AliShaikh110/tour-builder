"use client";

import { Code, EllipsisVertical, Eye, PencilLine, Rotate3d, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { MediaImage } from "@/components/media-image";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { errorMessage } from "@/lib/api";
import { formatBytes, formatEditedAt, plural } from "@/lib/format";
import { deleteSpin } from "@/lib/spins/api";
import { spinEmbedCode } from "@/lib/spins/share";
import type { SpinSummary } from "@/lib/spins/types";

export function SpinCard({ spin, onDeleted }: { spin: SpinSummary; onDeleted: (spinId: string) => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const editHref = `/spins/${spin.id}/edit`;

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteSpin(spin.id);
      onDeleted(spin.id);
      toast.success(`Deleted “${spin.title}”`);
    } catch (error) {
      toast.error(`Couldn't delete “${spin.title}”`, { description: errorMessage(error) });
      setDeleting(false);
    }
  }

  async function copyEmbed() {
    try {
      await navigator.clipboard.writeText(spinEmbedCode(window.location.origin, spin, { kind: "responsive" }));
      toast.success("Embed code copied", {
        description: spin.status === "published" ? "Paste it into any website or product page." : "Publish the spin so visitors can see it.",
      });
    } catch {
      toast.error("Couldn't copy", { description: "Open the editor's Share tab to copy the code." });
    }
  }

  return (
    <li
      aria-busy={deleting}
      className="group/card relative flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10 transition-[box-shadow,transform,opacity] duration-200 ease-out focus-within:ring-2 focus-within:ring-ring hover:-translate-y-0.5 hover:shadow-[0_12px_32px_-12px_oklch(0_0_0/0.6)] hover:ring-foreground/20 aria-busy:opacity-50 motion-reduce:hover:translate-y-0"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-[#f4f3f0]">
        <MediaImage
          src={spin.coverUrl}
          alt=""
          className="size-full object-contain! transition-transform duration-500 ease-out group-hover/card:scale-[1.04] motion-reduce:group-hover/card:scale-100"
        />
        <span className="absolute right-3 bottom-3 flex items-center gap-1 rounded-full bg-black/55 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-sm">
          <Rotate3d className="size-3.5" aria-hidden="true" />
          360°
        </span>
        {spin.status === "draft" && (
          <Badge className="absolute top-3 left-3 bg-background/85 text-foreground backdrop-blur-sm">Draft</Badge>
        )}
      </div>
      <div className="flex items-start gap-2 py-3 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium">
            {/* The link's ::after covers the whole card so it is one click target. */}
            <Link href={editHref} className="outline-none after:absolute after:inset-0 after:content-['']">
              {spin.title}
            </Link>
          </h2>
          <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
            {spin.frameCount ? plural(spin.frameCount, "frame") : "No frames yet"} ·{" "}
            {spin.storageBytes > 0 && <span title="What this spin's frames take up in storage">{formatBytes(spin.storageBytes)} · </span>}
            {spin.sourceKind === "images" ? "From photos" : spin.sourceKind === "video" ? "From video" : "Empty"} ·{" "}
            <time dateTime={new Date(spin.updatedAt).toISOString()}>{formatEditedAt(spin.updatedAt)}</time>
          </p>
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="relative z-10" aria-label={`Options for ${spin.title}`}>
              <EllipsisVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link href={editHref}>
                <PencilLine />
                Open editor
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild disabled={spin.frameCount === 0}>
              <Link href={`/spins/${spin.id}`}>
                <Eye />
                Open viewer
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={spin.frameCount === 0} onSelect={() => void copyEmbed()}>
              <Code />
              Copy embed code
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={deleting} onSelect={() => setConfirmOpen(true)}>
              <Trash2 />
              Delete spin
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{spin.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The product spin and its {plural(spin.frameCount, "frame")} are deleted from your account, and embeds of it stop
              working. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep spin</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleDelete()}>
              Delete spin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
