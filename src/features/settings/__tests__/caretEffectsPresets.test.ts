import { describe, expect, it } from "vitest";
import { presetAppearance } from "@/editor/core/cm/caretFx/config";
import { CARET_FX_DEFAULTS, CARET_FX_RANGES } from "@/editor/core/cm/caretFx/defaults";
import { WINC_CARET_PRESETS } from "@/editor/core/cm/caretFx/presets";
import { validateEditorExtras } from "@/platform/editorSettings";

const CARET_KEYS = Object.keys(CARET_FX_DEFAULTS) as Array<keyof typeof CARET_FX_DEFAULTS>;

describe("Winc caret animation presets", () => {
  it("presetAppearance(cyber-comet) yields every caret field with effects on and gliding movement", () => {
    expect(WINC_CARET_PRESETS).toHaveLength(42);
    const preset = WINC_CARET_PRESETS.find((p) => p.id === "cyber-comet");
    expect(preset).toBeDefined();
    const app = presetAppearance(preset!);
    expect(app.smoothCaretEffects).toBe(true);
    expect(app.smoothCaretMovement).toBe(true);
    expect(app.caretMovementStyle).toBe("gliding");
    for (const [key, value] of Object.entries(preset!.editor)) {
      if (key === "smoothCaretMovement") continue;
      expect(app[key]).toBe(value);
    }
    for (const key of CARET_KEYS) expect(app).toHaveProperty(key);
  });

  it.each(WINC_CARET_PRESETS.map((preset) => [preset.id, preset] as const))(
    "maps %s to values within the validated ranges",
    (_id, preset) => {
      const app = presetAppearance(preset);
      for (const key of CARET_KEYS) expect(typeof app[key]).toBe(typeof CARET_FX_DEFAULTS[key]);
      for (const [key, [min, max]] of Object.entries(CARET_FX_RANGES) as Array<
        [keyof typeof CARET_FX_RANGES, readonly [number, number]]
      >) {
        const value = app[key] as number;
        expect(value).toBeGreaterThanOrEqual(min);
        expect(value).toBeLessThanOrEqual(max);
        if (key === "smoothCaretAfterimage" || key === "smoothCaretTrailChain") {
          expect(Number.isInteger(value)).toBe(true);
        }
      }
      expect(["critical", "bouncy"]).toContain(app.smoothCaretSpring);
      expect(["off", "auto", "on"]).toContain(app.smoothCaretReducedMotion);

      const validated = validateEditorExtras({ appearance: app }).appearance;
      for (const key of CARET_KEYS) expect(validated[key]).toBe(app[key]);
      expect(validated.smoothCaretMovement).toBe(app.smoothCaretMovement);
      expect(validated.caretMovementStyle).toBe(app.caretMovementStyle);
    },
  );
});

describe("validateEditorExtras caret effect validation", () => {
  it("clamps numeric fields, rounds counts and rejects invalid enums and non-string colours", () => {
    const appearance = validateEditorExtras({
      appearance: {
        smoothCaretDuration: 5,
        smoothCaretTrailSize: -2,
        smoothCaretAfterimage: 20,
        smoothCaretTrailChain: -1,
        smoothCaretGlow: 9,
        smoothCaretSpringDamping: 0.01,
        smoothCaretMomentum: -1,
        smoothCaretTrailTaper: 3,
        smoothCaretSpring: "wobbly",
        smoothCaretReducedMotion: "sometimes",
        cursorColor: 42,
        cursorColorDark: null,
        cursorColorLight: false,
        smoothCaretGlowColor: 7,
        smoothCaretTrailGradientColor: {},
        caretBlinkPeriod: 333,
      },
    }).appearance;
    expect(appearance.smoothCaretDuration).toBe(20);
    expect(appearance.smoothCaretTrailSize).toBe(0);
    expect(appearance.smoothCaretAfterimage).toBe(12);
    expect(appearance.smoothCaretTrailChain).toBe(0);
    expect(appearance.smoothCaretGlow).toBe(2);
    expect(appearance.smoothCaretSpringDamping).toBe(0.05);
    expect(appearance.smoothCaretMomentum).toBe(0);
    expect(appearance.smoothCaretTrailTaper).toBe(1);
    expect(appearance.smoothCaretSpring).toBe("critical");
    expect(appearance.smoothCaretReducedMotion).toBe("off");
    expect(appearance.cursorColor).toBe("");
    expect(appearance.cursorColorDark).toBe("");
    expect(appearance.cursorColorLight).toBe("");
    expect(appearance.smoothCaretGlowColor).toBe("");
    expect(appearance.smoothCaretTrailGradientColor).toBe("accent");
    expect(appearance.caretBlinkPeriod).toBe(333);
  });

  it("keeps zero spring damping (auto) and clamps non-zero damping to 0.05–5", () => {
    expect(
      validateEditorExtras({ appearance: { smoothCaretSpringDamping: 0 } }).appearance.smoothCaretSpringDamping,
    ).toBe(0);
    expect(
      validateEditorExtras({ appearance: { smoothCaretSpringDamping: 99 } }).appearance.smoothCaretSpringDamping,
    ).toBe(5);
  });

  it("rounds afterimage and trail chain counts to integers", () => {
    const appearance = validateEditorExtras({
      appearance: { smoothCaretAfterimage: 4.6, smoothCaretTrailChain: 2.7 },
    }).appearance;
    expect(appearance.smoothCaretAfterimage).toBe(5);
    expect(appearance.smoothCaretTrailChain).toBe(3);
  });

  it("supplies every caret default from CARET_FX_DEFAULTS", () => {
    const appearance = validateEditorExtras({}).appearance;
    for (const key of CARET_KEYS) expect(appearance[key]).toBe(CARET_FX_DEFAULTS[key]);
  });
});
