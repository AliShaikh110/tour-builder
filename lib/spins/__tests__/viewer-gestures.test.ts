import { describe, expect, it } from "vitest";
import { dragIntent } from "../viewer-engine";

// Which presses count as turning the spin (and so may load more frames), and which are a finger
// scrolling the page past it.

describe("dragIntent", () => {
  it("waits until a finger has moved more than a few pixels", () => {
    expect(dragIntent(0, 0, "touch")).toBe("wait");
    expect(dragIntent(6, 7, "touch")).toBe("wait");
  });

  it("takes a finger moving mostly up or down for a page scroll", () => {
    expect(dragIntent(2, 30, "touch")).toBe("scroll");
    expect(dragIntent(-9, -40, "touch")).toBe("scroll");
    expect(dragIntent(12, 12, "touch")).toBe("scroll");
  });

  it("takes a finger moving mostly sideways for turning it", () => {
    expect(dragIntent(14, 3, "touch")).toBe("turn");
    expect(dragIntent(-25, 10, "touch")).toBe("turn");
  });

  it("lets a mouse turn it after a small movement in any direction (it can't scroll the page)", () => {
    expect(dragIntent(2, 1, "mouse")).toBe("wait");
    expect(dragIntent(0, 4, "mouse")).toBe("turn");
    expect(dragIntent(5, 0, "pen")).toBe("wait");
    expect(dragIntent(7, 0, "pen")).toBe("turn");
  });

  it("pans in any direction once zoomed in", () => {
    expect(dragIntent(0, 30, "touch", true)).toBe("turn");
  });
});
