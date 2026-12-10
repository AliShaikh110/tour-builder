import { describe, expect, it } from "vitest";
import {
  formError,
  initialWizardState,
  wizardReducer,
  type WizardAction,
  type WizardPhoto,
  type WizardState,
} from "../wizard-state";

function run(...actions: WizardAction[]): WizardState {
  return actions.reduce(wizardReducer, initialWizardState);
}

function photo(id: string): WizardPhoto {
  return { id, file: new File([], `${id}.jpg`), status: "reading" };
}

describe("create tour form", () => {
  it("needs a title, nothing else", () => {
    expect(formError(initialWizardState)).toMatch(/title/i);
    expect(formError(run({ type: "setTitle", title: "   " }))).toMatch(/title/i);
    expect(formError(run({ type: "setTitle", title: "Campus" }))).toBeNull();
  });

  it("starts as Other and keeps the category picked", () => {
    expect(initialWizardState.category).toBe("other");
    const state = run({ type: "setCategory", category: "real-estate" });
    expect(state.category).toBe("real-estate");
    expect(wizardReducer(state, { type: "reset" }).category).toBe("other");
  });

  it("clears the error once the title changes", () => {
    const state = run({ type: "setError", error: "Give your tour a title to continue." });
    expect(state.error).not.toBeNull();
    expect(wizardReducer(state, { type: "setTitle", title: "C" }).error).toBeNull();
  });

  it("adds, updates and removes photos", () => {
    let state = run({ type: "addPhotos", photos: [photo("a"), photo("b")] });
    state = wizardReducer(state, { type: "updatePhoto", id: "a", patch: { status: "ready", width: 4000, height: 2000 } });
    expect(state.photos[0]).toMatchObject({ status: "ready", width: 4000, height: 2000 });
    expect(state.photos[1].status).toBe("reading");
    state = wizardReducer(state, { type: "removePhoto", id: "b" });
    expect(state.photos.map((p) => p.id)).toEqual(["a"]);
  });

  it("resets to an empty form", () => {
    const state = run({ type: "setTitle", title: "Campus" }, { type: "addPhotos", photos: [photo("a")] }, { type: "reset" });
    expect(state).toEqual(initialWizardState);
  });
});
