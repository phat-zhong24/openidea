/** Shared types for the Winc-style caret animation engine and painter. */

export interface Point {
  x: number;
  y: number;
}

/** Left edge, top edge, width and height in CSS pixels relative to the editor overlay. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Four corners: top-left, top-right, bottom-right, bottom-left. */
export type Corners = [Point, Point, Point, Point];

export type CaretStyle = "line" | "block" | "underline" | "hollow";

export type CaretMovement = "off" | "snappy" | "gliding";
export type CaretSpring = "critical" | "bouncy";
export type ReducedMotionMode = "off" | "auto" | "on";

export interface CaretFxConfig {
  enabled: boolean;
  movement: CaretMovement;
  durationMs: number;
  trail: boolean;
  trailSize: number;
  afterimage: number;
  trailGradient: boolean;
  trailGradientColor: string;
  glow: number;
  glowColor: string;
  spring: CaretSpring;
  /** 0 = derive from `spring` (critical 1.0, bouncy 0.62). */
  springDamping: number;
  momentum: number;
  trailTaper: number;
  highlight: number;
  softBlink: number;
  afterglow: number;
  roundCaps: number;
  adaptiveGlow: number;
  autoContrast: number;
  scrollTrail: number;
  selectionAnchors: number;
  trailChain: number;
  stretch: number;
  trailCore: number;
  clickRipple: number;
  idleBreath: number;
  speedTint: number;
  selectionFade: number;
  cursorColor: string;
  cursorColorDark: string;
  cursorColorLight: string;
  reducedMotion: ReducedMotionMode;
  adaptiveQuality: boolean;
  blink: boolean;
  blinkPeriodMs: number;
  blockCaret: boolean;
}

/** A caret the engine should animate; `rect` is the final resting place. */
export interface CaretTarget {
  /** Document, pane and position identity. A changed key starts a new move. */
  key: { doc: number; pane: number; pos: number };
  /** Stable slot among simultaneously drawn carets (matches previous frame). */
  slot: number;
  rect: Rect;
  style: CaretStyle;
  opacity: number;
  durationScale: number;
  primary: boolean;
}

export interface CaretAfterimage {
  corners: Corners;
  alpha: number;
}

export interface CaretFadePose {
  corners: Corners;
  alpha: number;
}

export interface CaretPose {
  /** Resting target rectangle. */
  rect: Rect;
  /** Moving corners while the caret is animating; undefined at rest. */
  corners?: Corners;
  afterimages: (CaretAfterimage | null)[];
  chain: (CaretAfterimage | null)[];
  direction: [number, number];
  style: CaretStyle;
  opacity: number;
  /** Speed-driven momentum energy, 0..1. */
  energy: number;
  /** Landing afterglow, 0..1. */
  afterglow: number;
  primary: boolean;
}

export interface CaretFrame {
  poses: CaretPose[];
  fades: CaretFadePose[];
}

/** RGBA with 0..1 channels; painter's internal colour representation. */
export interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface CaretTheme {
  /** Caret colour resolved from `--caret` / `--fg-strong` (or settings override). */
  caret: Color;
  /** Accent colour (`--accent`). */
  accent: Color;
  /** Editor background colour. */
  background: Color;
  dark: boolean;
}

/** A click ripple: center in overlay coordinates plus elapsed seconds. */
export interface CaretRipple {
  x: number;
  y: number;
  ageSec: number;
}

/** Everything the painter needs besides the frame. */
export interface PaintOptions {
  width: number;
  height: number;
  /** Blink opacity for carets at rest, 0..1. */
  blinkAlpha: number;
  /** Idle breath amount 0..1 (requires elapsed time). */
  breath: number;
  /** Device pixel ratio / backing store scale. */
  scale: number;
  /** Adaptive effect quality 0.25..1. */
  quality: number;
  /** Reduced-motion mode is active. */
  reduced: boolean;
  theme: CaretTheme;
  ripple?: CaretRipple | null;
  /** Time in seconds since the blink epoch, for subtle time-based extras. */
  nowSec: number;
}
