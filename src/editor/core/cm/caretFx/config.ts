import { CARET_FX_DEFAULTS, CARET_FX_RANGES, type CaretFxSettingKey } from "./defaults";
import type { WincCaretPreset } from "./presets";
import type { CaretFxConfig, CaretMovement, CaretSpring, ReducedMotionMode } from "./types";

type Loose = Record<string, unknown>;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const num = (raw: unknown, key: CaretFxSettingKey): number => {
  const fallback = CARET_FX_DEFAULTS[key] as number;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const [min, max] = CARET_FX_RANGES[key as keyof typeof CARET_FX_RANGES] ?? [0, Number.MAX_VALUE];
  return clamp(raw, min, max);
};
const str = (raw: unknown, fallback: string): string => (typeof raw === "string" ? raw : fallback);
const bool = (raw: unknown, fallback: boolean): boolean => (typeof raw === "boolean" ? raw : fallback);

/** Resolve the Winc-style caret effect configuration from editor appearance settings. */
export function resolveCaretFxConfig(appearance: Loose): CaretFxConfig {
  const a = appearance ?? {};
  const legacyMovement = str(a.caretMovementStyle, "snappy");
  const movement: CaretMovement = bool(a.smoothCaretMovement, false)
    ? legacyMovement === "gliding"
      ? "gliding"
      : "snappy"
    : "off";
  const spring: CaretSpring = a.smoothCaretSpring === "bouncy" ? "bouncy" : "critical";
  const reduced = str(a.smoothCaretReducedMotion, "off");
  const reducedMotion: ReducedMotionMode = reduced === "auto" || reduced === "on" ? reduced : "off";
  return {
    enabled: bool(a.smoothCaretEffects, false),
    movement,
    durationMs: num(a.smoothCaretDuration, "smoothCaretDuration"),
    trail: bool(a.smoothCaretTrail, CARET_FX_DEFAULTS.smoothCaretTrail),
    trailSize: num(a.smoothCaretTrailSize, "smoothCaretTrailSize"),
    afterimage: Math.round(num(a.smoothCaretAfterimage, "smoothCaretAfterimage")),
    trailGradient: bool(a.smoothCaretTrailGradient, false),
    trailGradientColor: str(a.smoothCaretTrailGradientColor, "accent"),
    glow: num(a.smoothCaretGlow, "smoothCaretGlow"),
    glowColor: str(a.smoothCaretGlowColor, ""),
    spring,
    springDamping: num(a.smoothCaretSpringDamping, "smoothCaretSpringDamping"),
    momentum: num(a.smoothCaretMomentum, "smoothCaretMomentum"),
    trailTaper: num(a.smoothCaretTrailTaper, "smoothCaretTrailTaper"),
    highlight: num(a.smoothCaretHighlight, "smoothCaretHighlight"),
    softBlink: num(a.smoothCaretSoftBlink, "smoothCaretSoftBlink"),
    afterglow: num(a.smoothCaretAfterglow, "smoothCaretAfterglow"),
    roundCaps: num(a.smoothCaretRoundCaps, "smoothCaretRoundCaps"),
    adaptiveGlow: num(a.smoothCaretAdaptiveGlow, "smoothCaretAdaptiveGlow"),
    autoContrast: num(a.cursorAutoContrast, "cursorAutoContrast"),
    scrollTrail: num(a.smoothCaretScrollTrail, "smoothCaretScrollTrail"),
    selectionAnchors: num(a.smoothCaretSelectionAnchors, "smoothCaretSelectionAnchors"),
    trailChain: Math.round(num(a.smoothCaretTrailChain, "smoothCaretTrailChain")),
    stretch: num(a.smoothCaretStretch, "smoothCaretStretch"),
    trailCore: num(a.smoothCaretTrailCore, "smoothCaretTrailCore"),
    clickRipple: num(a.smoothCaretClickRipple, "smoothCaretClickRipple"),
    idleBreath: num(a.smoothCaretIdleBreath, "smoothCaretIdleBreath"),
    speedTint: num(a.smoothCaretSpeedTint, "smoothCaretSpeedTint"),
    selectionFade: num(a.smoothCaretSelectionFade, "smoothCaretSelectionFade"),
    cursorColor: str(a.cursorColor, ""),
    cursorColorDark: str(a.cursorColorDark, ""),
    cursorColorLight: str(a.cursorColorLight, ""),
    reducedMotion,
    adaptiveQuality: bool(a.smoothCaretAdaptiveQuality, false),
    blink: bool(a.caretBlinking, true),
    blinkPeriodMs: clamp(typeof a.caretBlinkPeriod === "number" ? a.caretBlinkPeriod : 500, 100, 5000),
    blockCaret: bool(a.blockCaret, false),
  };
}

const WINC_MOVEMENT_STYLE: Record<string, string> = { snappy: "snappy", gliding: "gliding" };

/**
 * Full appearance fragment for a preset. Mirrors Winc's preset semantics: every
 * cursor-animation field is replaced, fields the preset omits fall back to the
 * built-in defaults; other editor settings are untouched.
 */
export function presetAppearance(preset: WincCaretPreset): Record<string, unknown> {
  const p = preset.editor as Loose;
  const out: Record<string, unknown> = { ...CARET_FX_DEFAULTS };
  for (const [key, value] of Object.entries(p)) {
    if (key === "smoothCaretMovement") continue;
    if (key in CARET_FX_DEFAULTS) out[key] = value;
  }
  const movement = typeof p.smoothCaretMovement === "string" ? p.smoothCaretMovement : "gliding";
  const on = movement !== "off";
  out.smoothCaretEffects = on;
  // Keep OpenIDEA's legacy CSS glide in sync as a fallback for unfocused/IME frames.
  out.smoothCaretMovement = on;
  out.caretMovementStyle = WINC_MOVEMENT_STYLE[movement] ?? "gliding";
  return out;
}
