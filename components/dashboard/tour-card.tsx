"use client";

import { Download, EllipsisVertical, Eye, PencilLine, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { MediaImage } from "@/components/media-image";
import { useTourExport } from "@/components/use-tour-export";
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
import { CATEGORY_LABELS } from "@/lib/constants";
import { formatEditedAt, plural } from "@/lib/format";
import { deleteTour, type TourSummary } from "@/lib/tours-api";

export function TourCard({ tour, onDeleted }: { tour: TourSummary; onDeleted: (tourId: string) => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { exporting, exportTour } = useTourExport();
  const sceneCount = tour.sceneCount;
  const editHref = `/tours/${tour.id}/edit`;

  async function handleDelete() {
    setDeleting(true);
    try {
      await deleteTour(tour.id);
      onDeleted(tour.id);
      toast.success(`Deleted “${tour.title}”`);
    } catch (error) {
      toast.error(`Couldn't delete “${tour.title}”`, { description: errorMessage(error) });
      setDeleting(false);
    }
  }

  return (
    <li
      aria-busy={deleting}
      className="group/card relative flex flex-col overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10 transition-[box-shadow,transform,opacity] duration-200 ease-out focus-within:ring-2 focus-within:ring-ring hover:-translate-y-0.5 hover:shadow-[0_12px_32px_-12px_oklch(0_0_0/0.6)] hover:ring-foreground/20 aria-busy:opacity-50 motion-reduce:hover:translate-y-0"
    >
      <div className="relative aspect-video overflow-hidden bg-muted">
        <MediaImage
          src={tour.coverThumbUrl}
          alt=""
          className="size-full transition-transform duration-500 ease-out group-hover/card:scale-[1.03] motion-reduce:group-hover/card:scale-100"
        />
        {tour.status === "draft" && (
          <Badge className="absolute top-3 left-3 bg-background/85 text-foreground backdrop-blur-sm">
            Draft
          </Badge>
        )}
      </div>
      <div className="flex items-start gap-2 py-3 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium">
            {/* The link's ::after covers the whole card so it is one click target. */}
            <Link href={editHref} className="outline-none after:absolute after:inset-0 after:content-['']">
              {tour.title}
            </Link>
          </h2>
          <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
            {CATEGORY_LABELS[tour.category] ?? CATEGORY_LABELS.other} ·{" "}
            {sceneCount ? plural(sceneCount, "scene") : "No scenes yet"} ·{" "}
            <time dateTime={new Date(tour.updatedAt).toISOString()}>
              {formatEditedAt(tour.updatedAt)}
            </time>
          </p>
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="relative z-10" aria-label={`Options for ${tour.title}`}>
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
            <DropdownMenuItem asChild disabled={sceneCount === 0}>
              <Link href={`/tours/${tour.id}`}>
                <Eye />
                Open viewer
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={exporting} onSelect={() => void exportTour(tour)}>
              <Download />
              Export as .zip
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={deleting} onSelect={() => setConfirmOpen(true)}>
              <Trash2 />
              Delete tour
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{tour.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The tour and its {plural(sceneCount, "photo")} are deleted from your account. This
              can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep tour</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleDelete()}>
              Delete tour
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
