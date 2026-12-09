import type { TourCategory } from "@/lib/types";

export interface WizardPhoto {
  id: string;
  file: File;
  status: "reading" | "ready" | "error";
  width?: number;
  height?: number;
}

/** The Create tour form: a title, a category and the photos to start with. */
export interface WizardState {
  error: string | null;
  title: string;
  /** Used to filter tours on the dashboard; "other" unless the user picks one. */
  category: TourCategory;
  photos: WizardPhoto[];
}

export const initialWizardState: WizardState = {
  error: null,
  title: "",
  category: "other",
  photos: [],
};

export type WizardAction =
  | { type: "setTitle"; title: string }
  | { type: "setError"; error: string | null }
  | { type: "setCategory"; category: TourCategory }
  | { type: "addPhotos"; photos: WizardPhoto[] }
  | { type: "updatePhoto"; id: string; patch: Partial<WizardPhoto> }
  | { type: "removePhoto"; id: string }
  | { type: "reset" };

/** Why the form can't be submitted yet, or null when it's fine. */
export function formError(state: WizardState): string | null {
  return state.title.trim() ? null : "Give your tour a title to continue.";
}

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "setTitle":
      return { ...state, title: action.title, error: null };
    case "setError":
      return { ...state, error: action.error };
    case "setCategory":
      return { ...state, category: action.category };
    case "addPhotos":
      return { ...state, photos: [...state.photos, ...action.photos] };
    case "updatePhoto":
      return {
        ...state,
        photos: state.photos.map((p) => (p.id === action.id ? { ...p, ...action.patch } : p)),
      };
    case "removePhoto":
      return { ...state, photos: state.photos.filter((p) => p.id !== action.id) };
    case "reset":
      return initialWizardState;
  }
}
