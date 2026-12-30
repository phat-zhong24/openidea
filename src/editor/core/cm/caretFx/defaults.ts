/**
 * Winc-style caret animation settings. Every key mirrors the corresponding
 * `editor.smoothCaret*` / `cursor*` option of Winc, except `smoothCaretEffects`
 * which turns the whole effect stack on (Winc's `smoothCaretMovement != off`).
 */
export const CARET_FX_DEFAULTS = {
  smoothCaretEffects: false,
  smoothCaretDuration: 120,
  smoothCaretTrail: true,
  smoothCaretTrailSize: 1,
  smoothCaretAfterimage: 0,
  smoothCaretTrailGradient: false,
  smoothCaretTrailGradientColor: "accent",
  smoothCaretGlow: 0,
  smoothCaretGlowColor: "",
  smoothCaretSpring: "critical",
  smoothCaretSpringDamping: 0,
  smoothCaretMomentum: 0,
  smoothCaretTrailTaper: 0,
  smoothCaretHighlight: 0,
  smoothCaretSoftBlink: 0,
  smoothCaretAfterglow: 0,
  smoothCaretRoundCaps: 0,
  smoothCaretAdaptiveGlow: 0,
  cursorAutoContrast: 0,
  smoothCaretScrollTrail: 0,
  smoothCaretSelectionAnchors: 0,
  smoothCaretTrailChain: 0,
  smoothCaretStretch: 0,
  smoothCaretTrailCore: 0,
  smoothCaretClickRipple: 0,
  smoothCaretIdleBreath: 0,
  smoothCaretSpeedTint: 0,
  smoothCaretSelectionFade: 0,
  cursorColor: "",
  cursorColorDark: "",
  cursorColorLight: "",
  smoothCaretReducedMotion: "off",
  smoothCaretAdaptiveQuality: false,
} as const;

export type CaretFxSettingKey = keyof typeof CARET_FX_DEFAULTS;

/** Exclusive upper bounds from Winc's `Config::*_RANGE` constants. */
export const CARET_FX_RANGES = {
  smoothCaretDuration: [20, 1000],
  smoothCaretTrailSize: [0, 3],
  smoothCaretAfterimage: [0, 12],
  smoothCaretGlow: [0, 2],
  smoothCaretSpringDamping: [0, 5],
  smoothCaretMomentum: [0, 2],
  smoothCaretTrailTaper: [0, 1],
  smoothCaretHighlight: [0, 1],
  smoothCaretSoftBlink: [0, 1],
  smoothCaretAfterglow: [0, 2],
  smoothCaretRoundCaps: [0, 1],
  smoothCaretAdaptiveGlow: [0, 1],
  cursorAutoContrast: [0, 1],
  smoothCaretScrollTrail: [0, 1],
  smoothCaretSelectionAnchors: [0, 1],
  smoothCaretTrailChain: [0, 4],
  smoothCaretStretch: [0, 1],
  smoothCaretTrailCore: [0, 1],
  smoothCaretClickRipple: [0, 2],
  smoothCaretIdleBreath: [0, 1],
  smoothCaretSpeedTint: [0, 1],
  smoothCaretSelectionFade: [0, 1],
} as const;
