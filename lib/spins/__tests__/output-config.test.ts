import { describe, expect, it } from "vitest";
import {
  checkResize,
  clampQuality,
  configKey,
  evenIndices,
  FRAME_COUNT_OPTIONS,
  heightForWidth,
  minResizeWidth,
  outputSize,
  pickVideoFrames,
  roundFps,
  suggestedFrameCount,
  timeAtProgress,
  widthForHeight,
} from "../processing/config";

describe("frame count options", () => {
  it("offers 36 to 360 frames, the angle between frames adding up to a whole turn", () => {
    expect(FRAME_COUNT_OPTIONS.map((o) => o.count)).toEqual([36, 72, 120, 180, 360]);
    expect(FRAME_COUNT_OPTIONS.map((o) => o.label)).toEqual(["Basic", "Standard", "Smooth", "Premium", "Ultra Smooth"]);
    for (const option of FRAME_COUNT_OPTIONS) expect(option.count * option.degrees).toBe(360);
  });

  it("suggests the default, or the most the turn can fill", () => {
    expect(suggestedFrameCount(500)).toBe(72);
    expect(suggestedFrameCount(60)).toBe(36);
    expect(suggestedFrameCount(20)).toBe(20);
  });
});

describe("resizing", () => {
  const native = { width: 1080, height: 1350 };

  it("keeps the shape both ways round", () => {
    expect(heightForWidth(native, 800)).toBe(1000);
    expect(widthForHeight(native, 1000)).toBe(800);
    expect(heightForWidth({ width: 1920, height: 1080 }, 1280)).toBe(720);
  });

  it("never makes frames bigger, nor too small", () => {
    expect(checkResize(native, 1200)).toEqual({ ok: false, message: expect.stringMatching(/can't be made bigger/) });
    expect(checkResize(native, 40).ok).toBe(false);
    expect(checkResize(native, 1080)).toEqual({ ok: true, size: native });
    expect(checkResize(native, 640)).toEqual({ ok: true, size: { width: 640, height: 800 } });
    // A wide frame: the height is the side that would get too small first.
    expect(minResizeWidth({ width: 2000, height: 500 })).toBe(400);
  });

  it("keeps the native size when resizing is off, whatever the other settings", () => {
    expect(outputSize(native, null)).toEqual(native);
    expect(outputSize(native, { width: 540, height: 675 })).toEqual({ width: 540, height: 675 });
    // An invalid resize (bigger than native) falls back to native rather than upscaling.
    expect(outputSize(native, { width: 4000, height: 5000 })).toEqual(native);
  });
});

describe("quality and settings keys", () => {
  it("clamps the quality to 10-100", () => {
    expect(clampQuality(5)).toBe(10);
    expect(clampQuality(150)).toBe(100);
    expect(clampQuality(81.6)).toBe(82);
    expect(clampQuality(Number.NaN)).toBe(82);
  });

  it("names the settings so the same ones can be recognised", () => {
    const base = { frameCount: 72, resize: null, quality: 82, shape: "auto" as const };
    expect(configKey(base)).toBe("n72-native-q82-auto");
    expect(configKey({ ...base, resize: { width: 800, height: 600 } })).toBe("n72-800x600-q82-auto");
    expect(configKey({ ...base, quality: 60 })).not.toBe(configKey(base));
  });
});

describe("pickVideoFrames", () => {
  // An even turn from 1 s to 9 s of a 30 fps video: frames 30 to 269 (240 frames).
  const timeAt = (p: number) => 1 + 8 * p;

  it.each([36, 72, 120, 180])("spreads %i frames evenly, each a different source frame", (count) => {
    const frames = pickVideoFrames(count, timeAt, 30, 30, 269);
    expect(frames).toHaveLength(count);
    expect(new Set(frames).size).toBe(count);
    for (let k = 1; k < count; k++) expect(frames[k]).toBeGreaterThan(frames[k - 1]);
    const gaps = frames.slice(1).map((f, k) => f - frames[k]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    expect(frames[0]).toBe(30);
  });

  it("never repeats a frame to reach the count: a short turn gives all the frames it has", () => {
    const frames = pickVideoFrames(360, timeAt, 30, 30, 269);
    expect(frames).toHaveLength(240);
    expect(frames).toEqual(Array.from({ length: 240 }, (_, k) => 30 + k));
  });

  it("follows an uneven turn (slow first half) by angle, not by time", () => {
    // Half the turn in the first 6 s, the other half in the last 2 s.
    const uneven = (p: number) => (p < 0.5 ? 1 + 12 * p : 7 + 4 * (p - 0.5));
    const frames = pickVideoFrames(36, uneven, 30, 30, 269);
    expect(frames[18]).toBe(Math.round(7 * 30 - 0.5));
    expect(new Set(frames).size).toBe(36);
  });

  it("keeps frames distinct where views crowd together", () => {
    const crowded = (p: number) => 1 + 0.001 * p; // the whole turn inside one frame's time
    const frames = pickVideoFrames(10, crowded, 30, 30, 269);
    expect(new Set(frames).size).toBe(10);
  });
});

describe("timeAtProgress", () => {
  it("finds the moment a fraction of the turn is reached", () => {
    const times = [0, 1, 2, 3, 4];
    const progress = [0, 0.25, 0.5, 0.75, 1];
    const timeAt = timeAtProgress(progress, times, 0, 4);
    expect(timeAt(0)).toBe(0);
    expect(timeAt(0.5)).toBeCloseTo(2, 9);
    expect(timeAt(0.625)).toBeCloseTo(2.5, 9);
  });
});

describe("photos and frame rates", () => {
  it("picks photos evenly", () => {
    expect(evenIndices(72, 36)).toEqual(Array.from({ length: 36 }, (_, k) => 2 * k));
    expect(evenIndices(10, 36)).toHaveLength(10);
  });

  it("takes a measured frame rate for the usual one it is close to", () => {
    expect(roundFps(29.6)).toBe(29.97);
    expect(roundFps(59.2)).toBe(59.94);
    expect(roundFps(24.1)).toBe(24);
    expect(roundFps(0)).toBe(30);
  });
});
