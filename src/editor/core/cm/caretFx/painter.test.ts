import { describe, expect, it } from "vitest";
import { autoContrast, css, mix, parseColor, relativeLuminance, withAlpha } from "./color";
import { resolveCaretFxConfig } from "./config";
import {
  cornersBounds,
  narrowQuad,
  offsetConvexQuad,
  paintCaretFrame,
  rectCorners,
  roundedQuadPath,
  roundedRectPath,
  stretchQuad,
  stretchRect,
  taperQuad,
  type PathSink,
} from "./painter";
import type { CaretFrame, CaretFxConfig, CaretPose, CaretTheme, PaintOptions } from "./types";

interface GradientRecord {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  stops: { offset: number; color: string }[];
}

class MockContext {
  fills: { style: unknown }[] = [];
  strokes: { style: string; lineWidth: number }[] = [];
  arcs: { cx: number; cy: number; r: number; a0: number; a1: number }[] = [];
  gradients: GradientRecord[] = [];
  clears: { x: number; y: number; w: number; h: number }[] = [];
  transforms: number[][] = [];
  numbers: number[] = [];
  fillStyle: unknown = "";
  strokeStyle = "";
  lineWidth = 1;

  private record(...values: number[]): void {
    for (const value of values) this.numbers.push(value);
  }

  save(): void {}
  restore(): void {}
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.record(a, b, c, d, e, f);
    this.transforms.push([a, b, c, d, e, f]);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.record(x, y, w, h);
    this.clears.push({ x, y, w, h });
  }
  beginPath(): void {}
  rect(x: number, y: number, w: number, h: number): void {
    this.record(x, y, w, h);
  }
  clip(): void {}
  moveTo(x: number, y: number): void {
    this.record(x, y);
  }
  lineTo(x: number, y: number): void {
    this.record(x, y);
  }
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.record(cpx, cpy, x, y);
  }
  closePath(): void {}
  fill(): void {
    this.fills.push({ style: this.fillStyle });
  }
  stroke(): void {
    this.strokes.push({ style: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  arc(cx: number, cy: number, r: number, a0: number, a1: number): void {
    this.record(cx, cy, r, a0, a1);
    this.arcs.push({ cx, cy, r, a0, a1 });
  }
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): { addColorStop(o: number, c: string): void } {
    this.record(x0, y0, x1, y1);
    const record: GradientRecord = { x0, y0, x1, y1, stops: [] };
    this.gradients.push(record);
    return {
      addColorStop(offset: number, color: string): void {
        record.stops.push({ offset, color });
      },
    };
  }
}

const THEME: CaretTheme = {
  caret: { r: 0.9, g: 0.9, b: 0.9, a: 1 },
  accent: { r: 0.2, g: 0.6, b: 1, a: 1 },
  background: { r: 0.08, g: 0.08, b: 0.1, a: 1 },
  dark: true,
};

function makeConfig(overrides: Record<string, unknown> = {}): CaretFxConfig {
  return resolveCaretFxConfig({
    smoothCaretEffects: true,
    smoothCaretMovement: true,
    caretMovementStyle: "gliding",
    ...overrides,
  });
}

function makeOptions(overrides: Partial<PaintOptions> = {}): PaintOptions {
  return {
    width: 200,
    height: 100,
    blinkAlpha: 1,
    breath: 0,
    scale: 2,
    quality: 1,
    reduced: false,
    theme: THEME,
    ripple: null,
    nowSec: 1,
    ...overrides,
  };
}

function makePose(overrides: Partial<CaretPose> = {}): CaretPose {
  const rect = overrides.rect ?? { x: 20, y: 10, w: 2, h: 18 };
  return {
    rect,
    corners: undefined,
    afterimages: [],
    chain: [],
    direction: [1, 0],
    style: "line",
    opacity: 1,
    energy: 0,
    afterglow: 0,
    primary: true,
    ...overrides,
  };
}

interface RunResult {
  ctx: MockContext;
  options: PaintOptions;
}

function run(frame: CaretFrame, config: CaretFxConfig, options: Partial<PaintOptions> = {}): RunResult {
  const ctx = new MockContext();
  const resolved = makeOptions(options);
  paintCaretFrame(ctx as unknown as CanvasRenderingContext2D, frame, config, resolved);
  return { ctx, options: resolved };
}

const alphaOf = (style: string): number => {
  const match = /rgba\([^,]+,[^,]+,[^,]+,([^)]+)\)/.exec(style);
  if (!match) throw new Error(`not an rgba colour: ${style}`);
  return Number(match[1]);
};

const contrastRatio = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number => {
  const la = relativeLuminance({ ...a, a: 1 });
  const lb = relativeLuminance({ ...b, a: 1 });
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

describe("caret colour", () => {
  it("parses hex, functional, transparent and named colours", () => {
    expect(parseColor("#fff")).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseColor("#F00")).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor("#0f08")).toEqual({ r: 0, g: 1, b: 0, a: 0x88 / 255 });
    const hex8 = parseColor("#ff000080");
    expect(hex8).not.toBeNull();
    expect(hex8!.r).toBe(1);
    expect(hex8!.g).toBe(0);
    expect(hex8!.b).toBe(0);
    expect(hex8!.a).toBeCloseTo(128 / 255, 5);

    expect(parseColor("rgb(255, 0, 0)")).toEqual({ r: 1, g: 0, b: 0, a: 1 });
    expect(parseColor("rgba(255, 0, 0, 0.5)")).toEqual({ r: 1, g: 0, b: 0, a: 0.5 });
    expect(parseColor("rgb(100% 50% 0% / 25%)")).toEqual({ r: 1, g: 0.5, b: 0, a: 0.25 });
    expect(parseColor("rgb(0 128 255 / .5)")).toEqual({ r: 0, g: 128 / 255, b: 1, a: 0.5 });

    const green = parseColor("hsl(120, 100%, 50%)");
    expect(green).not.toBeNull();
    expect(green!.r).toBeCloseTo(0, 6);
    expect(green!.g).toBeCloseTo(1, 6);
    expect(green!.b).toBeCloseTo(0, 6);
    expect(green!.a).toBe(1);
    expect(parseColor("hsla(240, 100%, 50%, 0.25)")).toEqual({ r: 0, g: 0, b: 1, a: 0.25 });
    expect(parseColor("hsl(0.5turn 100% 50%)")).toEqual({ r: 0, g: 1, b: 1, a: 1 });

    expect(parseColor("transparent")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseColor("white")).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseColor(" Black ")).toEqual({ r: 0, g: 0, b: 0, a: 1 });

    expect(parseColor("")).toBeNull();
    expect(parseColor("nope")).toBeNull();
    expect(parseColor("#12")).toBeNull();
    expect(parseColor("#gggggg")).toBeNull();
    expect(parseColor("rgb(1, 2)")).toBeNull();
    expect(parseColor("rgba(1, 2, 3, )")).toBeNull();
    expect(parseColor("hsl(120, 100%)")).toBeNull();
  });

  it("mixes, sets alpha and serialises as rgba()", () => {
    expect(mix({ r: 1, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 1, a: 1 }, 0.5)).toEqual({
      r: 0.5,
      g: 0,
      b: 0.5,
      a: 1,
    });
    expect(withAlpha({ r: 0, g: 0, b: 0, a: 1 }, 2).a).toBe(1);
    expect(withAlpha({ r: 0, g: 0, b: 0, a: 1 }, -1).a).toBe(0);
    expect(css({ r: 1, g: 0, b: 0, a: 0.5 })).toBe("rgba(255, 0, 0, 0.5)");
    expect(css({ r: 0.9, g: 0.9, b: 0.9, a: 1 })).toBe("rgba(230, 230, 230, 1)");
  });

  it("computes luminance and Winc-style auto contrast", () => {
    expect(relativeLuminance({ r: 0, g: 0, b: 0, a: 1 })).toBe(0);
    expect(relativeLuminance({ r: 1, g: 1, b: 1, a: 1 })).toBeCloseTo(1, 6);

    const lightBg = { r: 1, g: 1, b: 1, a: 1 };
    const paleCaret = { r: 0.7, g: 0.7, b: 0.7, a: 0.8 };
    const darkened = autoContrast(paleCaret, lightBg, 1);
    expect(darkened.r).toBeLessThan(paleCaret.r);
    expect(darkened.a).toBe(0.8);
    expect(contrastRatio(darkened, lightBg)).toBeGreaterThan(contrastRatio(paleCaret, lightBg));

    const darkBg = { r: 0.05, g: 0.05, b: 0.05, a: 1 };
    const dimCaret = { r: 0.3, g: 0.3, b: 0.3, a: 1 };
    const brightened = autoContrast(dimCaret, darkBg, 1);
    expect(brightened.r).toBeGreaterThan(dimCaret.r);
    expect(contrastRatio(brightened, darkBg)).toBeGreaterThan(contrastRatio(dimCaret, darkBg));

    expect(autoContrast(paleCaret, lightBg, 0)).toEqual(paleCaret);
    expect(autoContrast({ r: 0, g: 0, b: 0, a: 1 }, lightBg, 1)).toEqual({ r: 0, g: 0, b: 0, a: 1 });
  });
});

describe("caret geometry", () => {
  it("offsetConvexQuad matches Winc's expanded rect expectation", () => {
    const corners = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 18 },
      { x: 0, y: 18 },
    ] as const;
    const expanded = offsetConvexQuad([...corners], 1);
    const expected = [
      { x: -1, y: -1 },
      { x: 3, y: -1 },
      { x: 3, y: 19 },
      { x: -1, y: 19 },
    ];
    expanded.forEach((point, index) => {
      const wanted = expected[index]!;
      expect(point.x).toBeCloseTo(wanted.x, 3);
      expect(point.y).toBeCloseTo(wanted.y, 3);
    });
  });

  it("offsetConvexQuad stays finite for degenerate shapes", () => {
    const point = { x: 4, y: 4 };
    const expanded = offsetConvexQuad([point, point, point, point], 2);
    for (const p of expanded) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("taperQuad pulls the trailing corners inward", () => {
    const corners = rectCorners({ x: 0, y: 0, w: 30, h: 18 });
    const tapered = taperQuad(corners, [1, 0], 1);
    const trailingHeight = Math.abs(tapered[0].y) + Math.abs(tapered[3].y - 18);
    expect(trailingHeight).toBeLessThan(18);
    expect(trailingHeight).toBeGreaterThan(0);
    expect(tapered[0].y).toBeGreaterThan(0);
    expect(tapered[3].y).toBeLessThan(18);
    expect(tapered[1].y).toBeCloseTo(0, 2);
    expect(tapered[2].y).toBeCloseTo(18, 2);
    // Degenerate direction and zero strength leave the quad untouched.
    expect(taperQuad(corners, [0, 0], 1)).toEqual(corners);
    expect(taperQuad(corners, [1, 0], 0)).toEqual(corners);
  });

  it("stretchQuad elongates along the direction and narrows across it", () => {
    const rect = { x: 10, y: 10, w: 10, h: 18 };
    const stretched = stretchQuad(rectCorners(rect), [1, 0], 1);
    const bounds = cornersBounds(stretched);
    expect(bounds.w).toBeCloseTo(13, 5);
    expect(bounds.h).toBeCloseTo(15.84, 5);
    expect(bounds.x + bounds.w / 2).toBeCloseTo(15, 5);
    expect(bounds.y + bounds.h / 2).toBeCloseTo(19, 5);
    for (const p of stretched) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });

  it("stretchRect scales the resting rectangle around its centre", () => {
    const stretched = stretchRect({ x: 10, y: 10, w: 10, h: 18 }, [1, 0], 1);
    expect(stretched.w).toBeCloseTo(12.8, 5);
    expect(stretched.h).toBeCloseTo(16.2, 5);
    expect(stretched.x + stretched.w / 2).toBeCloseTo(15, 5);
    expect(stretched.y + stretched.h / 2).toBeCloseTo(19, 5);
  });

  it("narrowQuad shrinks across the direction only", () => {
    const rect = { x: 0, y: 0, w: 10, h: 18 };
    const narrowed = narrowQuad(rectCorners(rect), [1, 0], 0.5);
    const bounds = cornersBounds(narrowed);
    expect(bounds.w).toBeCloseTo(10, 5);
    expect(bounds.h).toBeCloseTo(9, 5);
    expect(bounds.x + bounds.w / 2).toBeCloseTo(5, 5);
    expect(bounds.y + bounds.h / 2).toBeCloseTo(9, 5);
  });

  it("builds finite rounded paths", () => {
    const numbers: number[] = [];
    const ops: string[] = [];
    const sink: PathSink = {
      moveTo(x, y) {
        ops.push("M");
        numbers.push(x, y);
      },
      lineTo(x, y) {
        ops.push("L");
        numbers.push(x, y);
      },
      quadraticCurveTo(cpx, cpy, x, y) {
        ops.push("Q");
        numbers.push(cpx, cpy, x, y);
      },
      closePath() {
        ops.push("Z");
      },
    };
    roundedQuadPath(sink, rectCorners({ x: 0, y: 0, w: 30, h: 18 }), 3);
    expect(ops).toContain("Q");
    expect(numbers.every(Number.isFinite)).toBe(true);

    const rectOps: string[] = [];
    roundedRectPath(
      {
        moveTo: () => rectOps.push("M"),
        lineTo: () => rectOps.push("L"),
        quadraticCurveTo: () => rectOps.push("Q"),
        closePath: () => rectOps.push("Z"),
      },
      { x: 0, y: 0, w: 2, h: 18 },
      1,
    );
    expect(rectOps.filter((op) => op === "Q")).toHaveLength(4);
  });
});

describe("paintCaretFrame", () => {
  it("clears, scales and draws trail plus target for a moving pose", () => {
    const config = makeConfig();
    const target = { x: 20, y: 10, w: 2, h: 18 };
    const frame: CaretFrame = {
      fades: [],
      poses: [
        makePose({
          rect: target,
          corners: rectCorners({ x: 19, y: 10, w: 2, h: 18 }),
          energy: 1,
        }),
      ],
    };
    const { ctx } = run(frame, config, { blinkAlpha: 0 });
    expect(ctx.clears).toEqual([{ x: 0, y: 0, w: 400, h: 200 }]);
    expect(ctx.transforms.at(-1)).toEqual([2, 0, 0, 2, 0, 0]);
    expect(ctx.fills).toHaveLength(2);
    expect(ctx.strokes).toHaveLength(0);
    expect(ctx.gradients).toHaveLength(0);
    for (const fill of ctx.fills) {
      expect(typeof fill.style).toBe("string");
      expect(String(fill.style)).toMatch(/^rgba\(/);
    }
  });

  it("draws no glow layers when glow is 0, and three stepped layers when enabled", () => {
    const target = { x: 20, y: 10, w: 2, h: 18 };
    const pose = makePose({
      rect: target,
      corners: rectCorners({ x: 19, y: 10, w: 2, h: 18 }),
      energy: 1,
    });
    const frame: CaretFrame = { fades: [], poses: [pose] };

    const off = run(frame, makeConfig({ smoothCaretGlow: 0 }), { quality: 1 });
    expect(off.ctx.fills).toHaveLength(2);

    const on = run(frame, makeConfig({ smoothCaretGlow: 2 }), { quality: 1 });
    expect(on.ctx.fills).toHaveLength(5);

    const lowQuality = run(frame, makeConfig({ smoothCaretGlow: 2 }), { quality: 0.3 });
    expect(lowQuality.ctx.fills).toHaveLength(3);
  });

  it("skips chain trails and glow when reduced motion is active", () => {
    const target = { x: 20, y: 10, w: 2, h: 18 };
    const frame: CaretFrame = {
      fades: [],
      poses: [
        makePose({
          rect: target,
          corners: rectCorners({ x: 19, y: 10, w: 2, h: 18 }),
          chain: [{ corners: rectCorners({ x: 15, y: 10, w: 2, h: 18 }), alpha: 0.5 }],
          energy: 1,
          afterglow: 1,
        }),
      ],
    };
    const config = makeConfig({
      smoothCaretGlow: 2,
      smoothCaretAfterglow: 0.5,
      smoothCaretStretch: 0.5,
      smoothCaretTrail: true,
      smoothCaretTrailGradient: true,
    });
    const { ctx } = run(frame, config, { reduced: true });
    expect(ctx.fills).toHaveLength(1);
    expect(ctx.gradients).toHaveLength(0);
    expect(ctx.strokes).toHaveLength(0);
  });

  it("draws an expanding, fading ripple ring unless disabled or reduced", () => {
    const frame: CaretFrame = { fades: [], poses: [makePose()] };
    const config = makeConfig({ smoothCaretClickRipple: 1 });
    const { ctx } = run(frame, config, {
      ripple: { x: 21, y: 19, ageSec: 0.055 },
    });
    expect(ctx.fills).toHaveLength(1);
    expect(ctx.arcs).toHaveLength(1);
    expect(ctx.strokes).toHaveLength(1);
    const arc = ctx.arcs[0]!;
    expect(arc.cx).toBe(21);
    expect(arc.cy).toBe(19);
    expect(arc.a0).toBe(0);
    expect(arc.a1).toBeCloseTo(Math.PI * 2, 6);
    expect(arc.r).toBeGreaterThan(7.56);
    expect(arc.r).toBeLessThan(33.56);
    const stroke = ctx.strokes[0]!;
    expect(stroke.lineWidth).toBeCloseTo(1.55, 6);
    expect(alphaOf(stroke.style)).toBeCloseTo(0.5063, 3);

    const reduced = run(frame, config, {
      reduced: true,
      ripple: { x: 21, y: 19, ageSec: 0.055 },
    });
    expect(reduced.ctx.strokes).toHaveLength(0);

    const disabled = run(frame, makeConfig({ smoothCaretClickRipple: 0 }), {
      ripple: { x: 21, y: 19, ageSec: 0.055 },
    });
    expect(disabled.ctx.strokes).toHaveLength(0);

    const expired = run(frame, config, {
      ripple: { x: 21, y: 19, ageSec: 0.22 },
    });
    expect(expired.ctx.strokes).toHaveLength(0);
  });

  it("uses a linear gradient along the trail when enabled", () => {
    const config = makeConfig({ smoothCaretTrailGradient: true, smoothCaretTrailGradientColor: "accent" });
    const frame: CaretFrame = {
      fades: [],
      poses: [
        makePose({
          corners: rectCorners({ x: 19, y: 10, w: 2, h: 18 }),
          energy: 1,
        }),
      ],
    };
    const { ctx } = run(frame, config);
    expect(ctx.gradients).toHaveLength(1);
    const gradient = ctx.gradients[0]!;
    expect(gradient.stops.map((stop) => stop.offset)).toEqual([0, 0.35, 0.5, 1]);
    expect(alphaOf(gradient.stops[0]!.color)).toBeCloseTo(0.35, 3);
    expect(alphaOf(gradient.stops[3]!.color)).toBeCloseTo(1, 3);
    expect(Number.isFinite(gradient.x0) && Number.isFinite(gradient.y0)).toBe(true);
    expect(Number.isFinite(gradient.x1) && Number.isFinite(gradient.y1)).toBe(true);
  });

  it("draws block carets translucent and adds highlights", () => {
    const frame: CaretFrame = {
      fades: [],
      poses: [makePose({ style: "block", rect: { x: 20, y: 10, w: 10, h: 18 } })],
    };
    const plain = run(frame, makeConfig({ smoothCaretHighlight: 0 }));
    expect(plain.ctx.fills).toHaveLength(1);
    expect(alphaOf(String(plain.ctx.fills[0]!.style))).toBeCloseTo(0.55, 3);

    const highlighted = run(frame, makeConfig({ smoothCaretHighlight: 0.8 }));
    expect(highlighted.ctx.fills).toHaveLength(3);
    // White top/left strips use 0.45 * strength * 1 on dark themes.
    expect(alphaOf(String(highlighted.ctx.fills[1]!.style))).toBeCloseTo(0.36, 3);
  });

  it("draws fades with their alpha", () => {
    const frame: CaretFrame = {
      poses: [],
      fades: [{ corners: rectCorners({ x: 5, y: 5, w: 2, h: 18 }), alpha: 0.4 }],
    };
    const { ctx } = run(frame, makeConfig());
    expect(ctx.fills).toHaveLength(1);
    expect(alphaOf(String(ctx.fills[0]!.style))).toBeCloseTo(0.4, 3);
  });

  it("never emits NaN for degenerate quads, zero directions or missing poses", () => {
    const degenerate = { x: 5, y: 5 };
    const degenerateCorners = [degenerate, degenerate, degenerate, degenerate] as const;
    const frame: CaretFrame = {
      fades: [{ corners: rectCorners({ x: 0, y: 0, w: 2, h: 18 }), alpha: 0.3 }],
      poses: [
        makePose({
          rect: { x: 10, y: 10, w: 2, h: 18 },
          corners: [...degenerateCorners],
          direction: [0, 0],
          energy: 1,
          afterglow: 0.8,
          style: "hollow",
          afterimages: [{ corners: [...degenerateCorners], alpha: 0.5 }],
          chain: [{ corners: [...degenerateCorners], alpha: 0.4 }],
        }),
        makePose({
          rect: { x: 20, y: 10, w: 2, h: 18 },
          corners: rectCorners({ x: 19, y: 10, w: 2, h: 18 }),
          direction: [1, 0],
          energy: 1,
          afterglow: 0.5,
          style: "block",
          afterimages: [{ corners: rectCorners({ x: 16, y: 10, w: 2, h: 18 }), alpha: 0.5 }],
          chain: [{ corners: rectCorners({ x: 17, y: 10, w: 2, h: 18 }), alpha: 0.4 }],
        }),
      ],
    };
    const config = makeConfig({
      smoothCaretGlow: 2,
      smoothCaretStretch: 1,
      smoothCaretTrailTaper: 1,
      smoothCaretRoundCaps: 1,
      smoothCaretTrailCore: 1,
      smoothCaretTrailGradient: true,
      smoothCaretTrailGradientColor: "#00ffcc",
      smoothCaretAfterglow: 0.5,
      smoothCaretHighlight: 1,
      smoothCaretClickRipple: 1,
      smoothCaretMomentum: 1,
      smoothCaretSpeedTint: 1,
    });
    const { ctx } = run(frame, config, { ripple: { x: 21, y: 19, ageSec: 0.05 } });
    expect(ctx.numbers.length).toBeGreaterThan(0);
    expect(ctx.numbers.every((value) => Number.isFinite(value))).toBe(true);
    for (const fill of ctx.fills) {
      if (typeof fill.style === "string") expect(fill.style).not.toContain("NaN");
    }
    for (const gradient of ctx.gradients) {
      for (const stop of gradient.stops) expect(stop.color).not.toContain("NaN");
    }
    for (const stroke of ctx.strokes) expect(stroke.style).not.toContain("NaN");

    // No poses at all still paints the ripple from its own centre without NaN.
    const empty = run({ fades: [], poses: [] }, config, { ripple: { x: 0, y: 0, ageSec: 0.05 } });
    expect(empty.ctx.strokes).toHaveLength(1);
    expect(empty.ctx.numbers.every((value) => Number.isFinite(value))).toBe(true);
  });
});
