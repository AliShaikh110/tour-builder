"use client";

import { ImageIcon, ImagePlus, LoaderCircle, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBytes, plural } from "@/lib/format";
import { IMAGE_ACCEPT, isAcceptedImage, isEquirectangular, readImageSize } from "@/lib/image";
import { cn } from "@/lib/utils";
import type { WizardAction, WizardPhoto } from "./wizard-state";

type Dispatch = (action: WizardAction) => void;

/** Drag-and-drop or browse for photos, with the list of photos picked so far. */
export function PhotoPicker({
  photos,
  dispatch,
  disabled = false,
}: {
  photos: WizardPhoto[];
  dispatch: Dispatch;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  function addFiles(files: FileList | null) {
    if (disabled || !files?.length) return;
    const accepted: WizardPhoto[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(files)) {
      if (isAcceptedImage(file)) accepted.push({ id: nanoid(8), file, status: "reading" });
      else rejected.push(file.name);
    }
    if (rejected.length) {
      toast.error(`Skipped ${plural(rejected.length, "file")}`, {
        description: `Only JPG, PNG and WebP photos are supported: ${rejected.join(", ")}`,
      });
    }
    dispatch({ type: "addPhotos", photos: accepted });
    for (const photo of accepted) {
      readImageSize(photo.file).then(
        (size) => dispatch({ type: "updatePhoto", id: photo.id, patch: { status: "ready", ...size } }),
        () => dispatch({ type: "updatePhoto", id: photo.id, patch: { status: "error" } }),
      );
    }
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer.files);
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    addFiles(event.target.files);
    event.target.value = "";
  }

  return (
    <>
      <div
        role="group"
        aria-label="Photo drop area"
        onDragOver={(e) => {
          e.preventDefault();
          if (disabled) return;
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-foreground/20 px-4 py-6 text-center transition-colors duration-150",
          dragging && "border-primary bg-primary/10",
          disabled && "opacity-60",
        )}
      >
        <ImagePlus
          aria-hidden="true"
          className={cn("size-8 text-muted-foreground transition-colors", dragging && "text-primary")}
        />
        <p className="text-sm text-muted-foreground">
          {dragging ? "Drop to add" : "Drag photos here, or"}
        </p>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => inputRef.current?.click()}>
          Browse files
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          multiple
          hidden
          onChange={handleInput}
          aria-label="Choose photos"
        />
      </div>
      {photos.length > 0 && <PhotoList photos={photos} dispatch={dispatch} disabled={disabled} />}
    </>
  );
}

function PhotoBadge({ photo }: { photo: WizardPhoto }) {
  if (photo.status === "reading") {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        <LoaderCircle className="animate-spin" aria-hidden="true" />
        Reading
      </Badge>
    );
  }
  if (photo.status === "error") return <Badge variant="destructive">Can&apos;t read</Badge>;
  return isEquirectangular(photo.width ?? 0, photo.height ?? 0) ? (
    <Badge className="bg-success/15 text-success">360°</Badge>
  ) : (
    <Badge className="bg-warning/15 text-warning" title="Not 2:1, so it will be added as a flat 2D scene">
      2D · not 2:1
    </Badge>
  );
}

function PhotoList({
  photos,
  dispatch,
  disabled,
}: {
  photos: WizardPhoto[];
  dispatch: Dispatch;
  disabled: boolean;
}) {
  const flat = photos.filter(
    (p) => p.status === "ready" && !isEquirectangular(p.width ?? 0, p.height ?? 0),
  ).length;
  return (
    <div className="mt-3">
      <ul className="max-h-48 space-y-1 overflow-y-auto pr-1" aria-label="Selected photos">
        {photos.map((photo) => (
          <li key={photo.id} className="flex items-center gap-3 rounded-lg bg-muted/50 py-1.5 pr-1.5 pl-3">
            <ImageIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{photo.file.name}</span>
              <span className="block text-xs text-muted-foreground tabular-nums">
                {photo.width ? `${photo.width} × ${photo.height} · ` : ""}
                {formatBytes(photo.file.size)}
              </span>
            </span>
            <PhotoBadge photo={photo} />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${photo.file.name}`}
              disabled={disabled}
              onClick={() => dispatch({ type: "removePhoto", id: photo.id })}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
      {flat > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {flat === 1
            ? "1 photo isn't 2:1 and will be added as a flat 2D scene."
            : `${flat} photos aren't 2:1 and will be added as flat 2D scenes.`}
        </p>
      )}
    </div>
  );
}
