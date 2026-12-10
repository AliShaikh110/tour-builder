"use client";

import { ArrowRight, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useReducer, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CategorySelect } from "@/components/category-select";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { errorMessage } from "@/lib/api";
import { plural } from "@/lib/format";
import { baseName, importImage } from "@/lib/image";
import { useTourStore } from "@/lib/store";
import { createTour } from "@/lib/tours-api";
import { PhotoPicker } from "./photo-picker";
import { formError, initialWizardState, wizardReducer } from "./wizard-state";

const TITLE_ID = "create-tour-title";
const ERROR_ID = "create-tour-error";
const CATEGORY_ID = "create-tour-category";
const CATEGORY_HINT_ID = "create-tour-category-hint";

/** One screen: name the tour, pick a category, add photos, create. */
export function CreateTourWizard({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [state, dispatch] = useReducer(wizardReducer, initialWizardState);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const addScenes = useTourStore((s) => s.addScenes);

  const creating = progress !== null;
  const readingPhotos = state.photos.some((p) => p.status === "reading");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (creating || readingPhotos) return;
    const error = formError(state);
    if (error) {
      dispatch({ type: "setError", error });
      titleRef.current?.focus();
      return;
    }

    const title = state.title.trim();
    const photos = state.photos.filter((p) => p.status === "ready");
    setProgress({ done: 0, total: photos.length });
    let tourId: string;
    try {
      tourId = (await createTour({ title, category: state.category })).id;
    } catch (error) {
      setProgress(null);
      toast.error("Couldn't create the tour", { description: errorMessage(error) });
      return;
    }

    let skipped = state.photos.length - photos.length;
    for (const [index, photo] of photos.entries()) {
      try {
        const size =
          photo.width && photo.height ? { width: photo.width, height: photo.height } : undefined;
        const image = await importImage(tourId, photo.file, { size });
        addScenes(tourId, [{ name: baseName(photo.file.name), ...image }]);
      } catch {
        skipped += 1;
      }
      setProgress({ done: index + 1, total: photos.length });
    }

    setProgress(null);
    dispatch({ type: "reset" });
    onOpenChange(false);
    toast.success(`Created “${title}”`, {
      description: skipped
        ? `${plural(skipped, "photo")} couldn't be uploaded and ${skipped === 1 ? "was" : "were"} skipped.`
        : undefined,
    });
    router.push(`/tours/${tourId}/edit`);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !creating && onOpenChange(next)}>
      <DialogContent
        showCloseButton={!creating}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          titleRef.current?.focus();
        }}
        onInteractOutside={(e) => creating && e.preventDefault()}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="border-b px-5 pt-4 pb-3 pr-12 sm:px-6">
            <DialogTitle className="text-base">New virtual tour</DialogTitle>
            <DialogDescription className="mt-1">
              Name it, pick a category and add your photos. You can change everything later in the editor.
            </DialogDescription>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
            <fieldset disabled={creating} className="min-w-0 space-y-5">
              <div className="space-y-2">
                <Label htmlFor={TITLE_ID}>Tour title</Label>
                <Input
                  ref={titleRef}
                  id={TITLE_ID}
                  value={state.title}
                  onChange={(e) => dispatch({ type: "setTitle", title: e.target.value })}
                  maxLength={120}
                  placeholder="e.g. Riverside Campus Tour"
                  aria-invalid={state.error ? true : undefined}
                  aria-describedby={state.error ? ERROR_ID : undefined}
                  autoComplete="off"
                  className="h-11 px-3 text-base"
                />
                <p id={ERROR_ID} role="alert" className="min-h-5 text-sm text-destructive">
                  {state.error}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor={CATEGORY_ID}>Category</Label>
                <CategorySelect
                  id={CATEGORY_ID}
                  value={state.category}
                  onChange={(category) => dispatch({ type: "setCategory", category })}
                  aria-describedby={CATEGORY_HINT_ID}
                  selectClassName="h-11 pl-3 text-base md:text-sm"
                />
                <p id={CATEGORY_HINT_ID} className="text-xs text-muted-foreground">
                  Lets you filter your tours on the dashboard.
                </p>
              </div>

              <div className="space-y-2">
                <div className="space-y-0.5">
                  <p className="text-sm leading-none font-medium">
                    Photos <span className="font-normal text-muted-foreground">(optional)</span>
                  </p>
                  <p className="pt-1 text-xs text-muted-foreground">
                    360° panoramas (2:1 equirectangular) work best. JPG, PNG or WebP.
                  </p>
                </div>
                <PhotoPicker photos={state.photos} dispatch={dispatch} disabled={creating} />
              </div>
            </fieldset>

            {progress && progress.total > 0 && (
              <div className="mt-5 space-y-2" aria-live="polite">
                <p className="text-sm text-muted-foreground tabular-nums">
                  Saving photo {Math.min(progress.done + 1, progress.total)} of {progress.total}…
                </p>
                <Progress value={(progress.done / progress.total) * 100} aria-label="Saving photos" />
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-3 sm:px-6">
            <Button
              type="button"
              variant="ghost"
              size="lg"
              disabled={creating}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={creating || readingPhotos} className="px-4">
              {creating && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {creating ? "Creating…" : readingPhotos ? "Reading photos…" : "Create tour"}
              {!creating && !readingPhotos && <ArrowRight aria-hidden="true" />}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
