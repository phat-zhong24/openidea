/**
 * Winc-style caret motion engine, ported from
 * `Winc/crates/winc-app/src/app/animation/caret.rs`.
 *
 * Times (`now`, frame timestamps, sample timestamps) are DOMHighResTimeStamp
 * values in milliseconds. Spring physics runs in seconds internally.
 */

import type {
  CaretAfterimage,
  CaretFrame,
  CaretFxConfig,
  CaretPose,
  CaretStyle,
  CaretTarget,
  Corners,
  Point,
  Rect,
} from "./types";

// --- Constants -------------------------------------------------------------

/** Maximum time a single frame may advance (ms): avoids skipping animation after a stall. */
const MAX_FRAME_DURATION_MS = 33;
/** Spring displacement below which it resets (px). */
const SPRING_RESET_EPSILON = 0.001;
/** Spring velocity below which it counts as settled (px/s). */
const SPRING_RESET_VELOCITY = 0.05;
/** Spring displacement below which it is inactive for an elapsed==0 update (px). */
const SPRING_ACTIVE_EPSILON = 0.01;
/** Spring velocity above which it is still active (px/s). */
const SPRING_ACTIVE_VELOCITY = 5.0;
/** Corner distance threshold for ending the animation (px). */
const CORNER_ACTIVE_DISTANCE = 0.5;
/** Corner velocity threshold for keeping the animation alive (px/s). */
const CORNER_ACTIVE_VELOCITY = 5.0;
/** Geometry comparison tolerance (px). */
const GEOMETRY_EPSILON = 0.01;
/** Horizontal jump <= this many caret widths is a short move. */
const SHORT_MOVE_THRESHOLD = 8.0;
/** Direction cosine above which a corner is "leading". */
const LEADING_SNAP_THRESHOLD = 0.5;
/** Leading corner duration at the 125 ms reference length (s). */
const SNAP_ANIMATION_LENGTH_SECONDS = 0.02;
/** Short horizontal move duration at the 125 ms reference length (s). */
const SHORT_ANIMATION_LENGTH_SECONDS = 0.05;
/** Reference animation length (s). */
const ANIMATION_LENGTH_SECONDS = 0.125;
/** Animation lengths above this reset inherited velocity (s). */
const ANIMATION_RESET_THRESHOLD_SECONDS = 0.075;
/** Trail distance is clamped to this many times the caret's longest edge. */
const MAX_TRAIL_DISTANCE_FACTOR = 100.0;
/** Trailing corner duration factors ordered from least to most leading. */
const RANK_TRAIL_FACTORS = [1.0, 0.9, 0.5, 0.3] as const;
/** Snappy duration scale relative to gliding. */
const SNAPPY_DURATION_SCALE = 0.55;
/** Snappy damping boost. */
const SNAPPY_DAMPING_BOOST = 0.35;
/** Maximum damping ratio. */
const MAX_DAMPING_RATIO = 5.0;
/** Damping ratio range minimum. */
const MIN_DAMPING_RATIO = 0.05;
/** Bouncy spring damping ratio when not explicitly configured. */
const BOUNCY_DAMPING_RATIO = 0.62;
/** Undamped spring allowed to run this factor of the animation length. */
const BOUNCY_SETTLE_FACTOR = 1.6;
/** Overdamped spring allowed to run this factor of the animation length. */
const OVERDAMPED_SETTLE_FACTOR = 2.2;
/** Rapid repeated move window (ms). */
const RAPID_MOVE_WINDOW_MS = 150;
/** Per-extra-rapid-move damping interpolation toward critical. */
const RAPID_OVERSHOOT_REDUCTION = 0.18;
/** Maximum stored afterimage samples. */
export const MAX_AFTERIMAGES = 12;
/** Afterimage lifetime (ms). */
const AFTERIMAGE_LIFETIME_MS = 180;
/** Fixed afterimage sampling interval (ms). */
const AFTERIMAGE_SAMPLE_INTERVAL_MS = 15;
/** Minimum corner movement between samples (px). */
const AFTERIMAGE_MIN_STEP = 0.25;
/** Peak afterimage alpha. */
const AFTERIMAGE_MAX_ALPHA = 0.25;
/** Maximum trail chain segments. */
export const MAX_TRAIL_CHAIN = 4;
/** Trail chain sampling interval (ms). */
const CHAIN_SAMPLE_INTERVAL_MS = 14;
/** Trail chain lifetime (ms). */
const CHAIN_LIFETIME_MS = 180;
/** Peak trail chain alpha. */
const CHAIN_MAX_ALPHA = 0.42;
/** Fade-out lifetime for document/pane changes and removed carets (ms). */
const FADE_OUT_LIFETIME_MS = 120;
/** Landing afterglow lifetime (ms). */
const AFTERGLOW_LIFETIME_MS = 200;
/** Speed that maps to full momentum energy (px/s). */
const MOMENTUM_REFERENCE_SPEED = 700.0;
/** Scroll trail lag factor relative to the movement. */
const SCROLL_TRAIL_FACTOR = 0.3;
/** f32 epsilon, used by the Rust original for exact-ish float comparisons. */
const F32_EPSILON = 1.1920929e-7;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Saturating `now - at` in milliseconds, matching `Instant::saturating_duration_since`. */
const satDiff = (now: number, at: number): number => Math.max(0, now - at);

// --- Geometry helpers ------------------------------------------------------

export interface CursorGeometry {
  origin: Point;
  width: number;
  height: number;
}

export function cursorGeometry(rect: Rect): CursorGeometry {
  return { origin: { x: rect.x, y: rect.y }, width: rect.w, height: rect.h };
}

function geometryRect(geometry: CursorGeometry): Rect {
  return {
    x: geometry.origin.x,
    y: geometry.origin.y,
    w: geometry.width,
    h: geometry.height,
  };
}

function geometryCenter(geometry: CursorGeometry): Point {
  return {
    x: geometry.origin.x + geometry.width / 2,
    y: geometry.origin.y + geometry.height / 2,
  };
}

function geometryIsFinite(geometry: CursorGeometry): boolean {
  return (
    Number.isFinite(geometry.origin.x) &&
    Number.isFinite(geometry.origin.y) &&
    Number.isFinite(geometry.width) &&
    Number.isFinite(geometry.height) &&
    geometry.width > 0 &&
    geometry.height > 0
  );
}

function pointLength(point: Point): number {
  return Math.hypot(point.x, point.y);
}

function normalizePoint(point: Point): Point {
  const length = pointLength(point);
  if (length === 0 || !Number.isFinite(length)) return { x: 0, y: 0 };
  return { x: point.x / length, y: point.y / length };
}

function hasSameBounds(left: CursorGeometry, right: CursorGeometry): boolean {
  return (
    Math.abs(left.width - right.width) <= GEOMETRY_EPSILON &&
    Math.abs(left.height - right.height) <= GEOMETRY_EPSILON &&
    Math.abs(left.origin.x - right.origin.x) <= GEOMETRY_EPSILON &&
    Math.abs(left.origin.y - right.origin.y) <= GEOMETRY_EPSILON
  );
}

function cloneCorners(corners: Corners): Corners {
  return [
    { x: corners[0].x, y: corners[0].y },
    { x: corners[1].x, y: corners[1].y },
    { x: corners[2].x, y: corners[2].y },
    { x: corners[3].x, y: corners[3].y },
  ];
}

function cornersAreFinite(corners: Corners): boolean {
  return corners.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function interpolateCorners(from: Corners, to: Corners, fraction: number): Corners {
  const mix = (a: Point, b: Point): Point => ({
    x: a.x + (b.x - a.x) * fraction,
    y: a.y + (b.y - a.y) * fraction,
  });
  return [mix(from[0], to[0]), mix(from[1], to[1]), mix(from[2], to[2]), mix(from[3], to[3])];
}

function cornersMaxDifference(a: Corners, b: Corners): number {
  let max = 0;
  for (let index = 0; index < 4; index += 1) {
    const aPoint = a[index]!;
    const bPoint = b[index]!;
    max = Math.max(max, Math.abs(aPoint.x - bPoint.x), Math.abs(aPoint.y - bPoint.y));
  }
  return max;
}

function mapPoint(point: Point, from: CursorGeometry, to: CursorGeometry, scaleX: number, scaleY: number): Point {
  return {
    x: to.origin.x + (point.x - from.origin.x) * scaleX,
    y: to.origin.y + (point.y - from.origin.y) * scaleY,
  };
}

function mapCorners(corners: Corners, from: CursorGeometry, to: CursorGeometry): Corners {
  const scaleX = to.width / from.width;
  const scaleY = to.height / from.height;
  return [
    mapPoint(corners[0], from, to, scaleX, scaleY),
    mapPoint(corners[1], from, to, scaleX, scaleY),
    mapPoint(corners[2], from, to, scaleX, scaleY),
    mapPoint(corners[3], from, to, scaleX, scaleY),
  ];
}

// --- Motion params ---------------------------------------------------------

/** Per-frame caret motion parameters; lengths are in seconds. */
export interface MotionParams {
  /** Base animation length (s). */
  animationLength: number;
  /** Short horizontal move duration (s). */
  shortAnimationLength: number;
  /** Leading corner duration (s). */
  snapAnimationLength: number;
  /** Trail strength: 0 off, 1 default, >1 exaggerated. */
  trailSize: number;
  /** Number of afterimages retained (0 off). */
  afterimageCount: number;
  /** Spring damping ratio: 1 critical, <1 underdamped, >1 overdamped. */
  dampingRatio: number;
  /** Speed-driven momentum strength (0 off). */
  momentum: number;
  /** Relative scroll trail factor (0 off). */
  scrollLag: number;
  /** Whether landing afterglow is recorded. */
  afterglow: boolean;
  /** Trail chain lag segments (0 off). */
  trailChain: number;
}

/** Scale the animation durations by a target's `durationScale` (clamped 0.25..2.0). */
export function scaleMotionParams(params: MotionParams, scale: number): MotionParams {
  const s = clamp(scale, 0.25, 2.0);
  return {
    ...params,
    animationLength: Math.max(params.animationLength * s, 0.004),
    shortAnimationLength: Math.max(params.shortAnimationLength * s, 0.004),
    snapAnimationLength: Math.max(params.snapAnimationLength * s, 0.004),
  };
}

export interface MotionParamsOptions {
  reduced?: boolean;
  quality?: number;
  scrollLag?: boolean;
}

function makeMotionParams(
  animationLength: number,
  trailSize: number,
  afterimageCount: number,
  dampingRatio: number,
): MotionParams {
  const length = clamp(animationLength, 0.001, 2.0);
  const scale = length / ANIMATION_LENGTH_SECONDS;
  return {
    animationLength: length,
    shortAnimationLength: SHORT_ANIMATION_LENGTH_SECONDS * scale,
    snapAnimationLength: SNAP_ANIMATION_LENGTH_SECONDS * scale,
    trailSize: clamp(trailSize, 0.0, 3.0),
    afterimageCount: Math.min(Math.trunc(afterimageCount), MAX_AFTERIMAGES),
    dampingRatio: clamp(dampingRatio, MIN_DAMPING_RATIO, MAX_DAMPING_RATIO),
    momentum: 0,
    scrollLag: 0,
    afterglow: false,
    trailChain: 0,
  };
}

/**
 * Resolve caret motion parameters from the effect config, mirroring Winc's
 * `App::advance_carets_into` / `preview_params`.
 */
export function motionParams(config: CaretFxConfig, opts: MotionParamsOptions = {}): MotionParams {
  if (opts.reduced) {
    const length = 0.001;
    const scale = length / ANIMATION_LENGTH_SECONDS;
    return {
      animationLength: length,
      shortAnimationLength: SHORT_ANIMATION_LENGTH_SECONDS * scale,
      snapAnimationLength: SNAP_ANIMATION_LENGTH_SECONDS * scale,
      trailSize: 0,
      afterimageCount: 0,
      dampingRatio: 1.0,
      momentum: 0,
      scrollLag: 0,
      afterglow: false,
      trailChain: 0,
    };
  }

  const snappy = config.movement === "snappy";
  let durationSeconds = Math.max(config.durationMs, 1) / 1000;
  if (snappy) durationSeconds *= SNAPPY_DURATION_SCALE;

  let dampingRatio =
    config.springDamping > 0 ? config.springDamping : config.spring === "bouncy" ? BOUNCY_DAMPING_RATIO : 1.0;
  if (snappy) dampingRatio += SNAPPY_DAMPING_BOOST;
  dampingRatio = clamp(dampingRatio, MIN_DAMPING_RATIO, MAX_DAMPING_RATIO);

  const trailSize = config.trail ? clamp(config.trailSize, 0.0, 3.0) : 0;

  const configuredAfterimages = clamp(config.afterimage, 0, MAX_AFTERIMAGES);
  const quality = opts.quality ?? 1;
  const afterimageCount =
    configuredAfterimages === 0 ? 0 : clamp(Math.ceil(configuredAfterimages * quality), 1, MAX_AFTERIMAGES);

  const momentum = clamp(config.momentum, 0.0, 2.0);
  const scrollTrail = clamp(config.scrollTrail, 0.0, 1.0);
  const scrollLag = opts.scrollLag && config.scrollTrail > 0 ? scrollTrail * SCROLL_TRAIL_FACTOR : 0;
  const afterglow = clamp(config.afterglow, 0.0, 2.0) > 0;
  const trailChain = clamp(Math.round(config.trailChain), 0, MAX_TRAIL_CHAIN);

  return {
    ...makeMotionParams(durationSeconds, trailSize, afterimageCount, dampingRatio),
    momentum,
    scrollLag,
    afterglow,
    trailChain,
  };
}

/** Parameters for the settings preview (no scroll lag, reduced motion yields a snap). */
export function previewParams(config: CaretFxConfig, opts: Omit<MotionParamsOptions, "scrollLag"> = {}): MotionParams {
  return motionParams(config, opts);
}

// --- Spring ----------------------------------------------------------------

/**
 * Analytic damped spring. `position` is target minus current; `velocity` its
 * time derivative. Exact solutions match Winc:
 * - critical / overdamped: `x(t) = (x0 + (w*x0 + v0)*t) * e^(-w*t)` with `w = 4a / L`.
 * - underdamped: `x(t) = e^(-a t) * (x0 cos(wd t) + ((v0 + a x0)/wd) sin(wd t))`.
 */
export class DampedSpringAnimation {
  position = 0;
  velocity = 0;

  update(elapsedSeconds: number, animationLength: number, dampingRatio: number): boolean {
    if (
      !Number.isFinite(elapsedSeconds) ||
      elapsedSeconds < 0 ||
      !Number.isFinite(animationLength) ||
      animationLength <= 0
    ) {
      this.reset();
      return false;
    }
    const damping = clamp(dampingRatio, MIN_DAMPING_RATIO, MAX_DAMPING_RATIO);
    const settleFactor = damping < 0.9999 ? BOUNCY_SETTLE_FACTOR : damping > 1.0001 ? OVERDAMPED_SETTLE_FACTOR : 1.0;
    const limit = animationLength * settleFactor;
    if (elapsedSeconds >= limit || this.isSettled()) {
      this.reset();
      return false;
    }
    if (elapsedSeconds === 0) return this.isActive();

    const alpha = 4.0 / animationLength;
    const initialPosition = this.position;
    const initialVelocity = this.velocity;
    if (damping >= 1.0) {
      const rate = alpha * damping;
      const decay = Math.exp(-rate * elapsedSeconds);
      const combinedVelocity = initialPosition * rate + initialVelocity;
      this.position = (initialPosition + combinedVelocity * elapsedSeconds) * decay;
      this.velocity = decay * (-initialPosition * rate - combinedVelocity * elapsedSeconds * rate + combinedVelocity);
    } else {
      const omegaD = (alpha * Math.sqrt(1.0 - damping * damping)) / damping;
      const coefficient = (initialVelocity + alpha * initialPosition) / omegaD;
      const theta = omegaD * elapsedSeconds;
      const sin = Math.sin(theta);
      const cos = Math.cos(theta);
      const decay = Math.exp(-alpha * elapsedSeconds);
      this.position = decay * (initialPosition * cos + coefficient * sin);
      this.velocity = decay * (initialVelocity * cos - (alpha * coefficient + omegaD * initialPosition) * sin);
    }

    if (!Number.isFinite(this.position) || !Number.isFinite(this.velocity) || this.isSettled()) {
      this.reset();
      return false;
    }
    return this.isActive();
  }

  isSettled(): boolean {
    return Math.abs(this.position) < SPRING_RESET_EPSILON && Math.abs(this.velocity) < SPRING_RESET_VELOCITY;
  }

  isActive(): boolean {
    return Math.abs(this.position) >= SPRING_ACTIVE_EPSILON || Math.abs(this.velocity) >= SPRING_ACTIVE_VELOCITY;
  }

  reset(): void {
    this.position = 0;
    this.velocity = 0;
  }
}

// --- Corners ---------------------------------------------------------------

/** Corner relative positions: top-left, top-right, bottom-right, bottom-left. */
export const CORNER_POSITIONS: [Point, Point, Point, Point] = [
  { x: -0.5, y: -0.5 },
  { x: 0.5, y: -0.5 },
  { x: 0.5, y: 0.5 },
  { x: -0.5, y: 0.5 },
];

/** One corner of the caret rectangle with horizontal/vertical follow springs. */
export class Corner {
  relativePosition: Point;
  currentPosition: Point = { x: 0, y: 0 };
  targetPosition: Point = { x: 0, y: 0 };
  horizontalAnimation = new DampedSpringAnimation();
  verticalAnimation = new DampedSpringAnimation();
  animationLength = 0;

  constructor(relativePosition: Point) {
    this.relativePosition = { x: relativePosition.x, y: relativePosition.y };
  }

  destination(geometry: CursorGeometry): Point {
    const center = geometryCenter(geometry);
    return {
      x: center.x + this.relativePosition.x * geometry.width,
      y: center.y + this.relativePosition.y * geometry.height,
    };
  }

  /** Cosine of the angle between this corner's direction and the travel direction. */
  directionAlignment(geometry: CursorGeometry): number {
    const destination = this.destination(geometry);
    const travelDirection = normalizePoint({
      x: destination.x - this.currentPosition.x,
      y: destination.y - this.currentPosition.y,
    });
    const cornerDirection = normalizePoint(this.relativePosition);
    return travelDirection.x * cornerDirection.x + travelDirection.y * cornerDirection.y;
  }

  snap(geometry: CursorGeometry): void {
    const destination = this.destination(geometry);
    this.currentPosition = { x: destination.x, y: destination.y };
    this.targetPosition = { x: destination.x, y: destination.y };
    this.horizontalAnimation.reset();
    this.verticalAnimation.reset();
  }

  hasMotion(): boolean {
    return (
      this.horizontalAnimation.position !== 0 ||
      this.horizontalAnimation.velocity !== 0 ||
      this.verticalAnimation.position !== 0 ||
      this.verticalAnimation.velocity !== 0
    );
  }

  isActive(): boolean {
    return (
      Math.abs(this.horizontalAnimation.position) > CORNER_ACTIVE_DISTANCE ||
      Math.abs(this.horizontalAnimation.velocity) > CORNER_ACTIVE_VELOCITY ||
      Math.abs(this.verticalAnimation.position) > CORNER_ACTIVE_DISTANCE ||
      Math.abs(this.verticalAnimation.velocity) > CORNER_ACTIVE_VELOCITY
    );
  }

  /** Retarget this corner at `geometry` using its leading rank and the trail params. */
  retarget(geometry: CursorGeometry, rank: number, params: MotionParams): void {
    const destination = this.destination(geometry);
    const horizontalJump = (destination.x - this.targetPosition.x) / Math.max(geometry.width, F32_EPSILON);
    const verticalJump = (destination.y - this.targetPosition.y) / Math.max(geometry.height, F32_EPSILON);
    const normalizedJump = normalizePoint({ x: horizontalJump, y: verticalJump });
    const cornerDirection = normalizePoint(this.relativePosition);
    const leadingAlignment = normalizedJump.x * cornerDirection.x + normalizedJump.y * cornerDirection.y;
    const isShortJump =
      Math.abs(horizontalJump) <= SHORT_MOVE_THRESHOLD && Math.abs(verticalJump) <= SPRING_RESET_EPSILON;

    const baseAnimationLength = isShortJump
      ? Math.min(params.animationLength, params.shortAnimationLength)
      : params.animationLength;
    const factor = RANK_TRAIL_FACTORS[Math.min(rank, 3)]!;
    const referenceAnimationLength =
      leadingAlignment > LEADING_SNAP_THRESHOLD ? params.snapAnimationLength : baseAnimationLength * factor;

    let animationLength: number;
    if (params.trailSize <= 1.0) {
      animationLength = baseAnimationLength + (referenceAnimationLength - baseAnimationLength) * params.trailSize;
    } else {
      const stretched = baseAnimationLength * (1.0 + (params.trailSize - 1.0) * 0.35);
      if (leadingAlignment > LEADING_SNAP_THRESHOLD) {
        animationLength = Math.max(params.snapAnimationLength / (0.5 + 0.5 * params.trailSize), 0.004);
      } else {
        animationLength = stretched * factor;
      }
    }
    this.animationLength = Math.max(animationLength, 0.004);

    if (this.animationLength > ANIMATION_RESET_THRESHOLD_SECONDS) {
      this.horizontalAnimation.reset();
      this.verticalAnimation.reset();
    }

    this.targetPosition = destination;
    this.horizontalAnimation.position = destination.x - this.currentPosition.x;
    this.verticalAnimation.position = destination.y - this.currentPosition.y;
  }

  /** Advance the springs; returns whether the corner is still moving. */
  update(elapsedSeconds: number, maxTrailDistance: number, dampingRatio: number): boolean {
    this.horizontalAnimation.update(elapsedSeconds, this.animationLength, dampingRatio);
    this.verticalAnimation.update(elapsedSeconds, this.animationLength, dampingRatio);
    this.horizontalAnimation.position = clamp(this.horizontalAnimation.position, -maxTrailDistance, maxTrailDistance);
    this.verticalAnimation.position = clamp(this.verticalAnimation.position, -maxTrailDistance, maxTrailDistance);
    this.currentPosition = {
      x: this.targetPosition.x - this.horizontalAnimation.position,
      y: this.targetPosition.y - this.verticalAnimation.position,
    };
    return this.isActive();
  }
}

// --- Caret motion ----------------------------------------------------------

interface AfterimageSample {
  corners: Corners;
  at: number;
}

interface CaretFade {
  corners: Corners;
  at: number;
}

const DEFAULT_DIRECTION: Point = { x: 1.0, y: 0.0 };

function staticTargetPose(target: CaretTarget): CaretPose {
  return {
    rect: { x: target.rect.x, y: target.rect.y, w: target.rect.w, h: target.rect.h },
    corners: undefined,
    afterimages: new Array<CaretAfterimage | null>(MAX_AFTERIMAGES).fill(null),
    chain: new Array<CaretAfterimage | null>(MAX_TRAIL_CHAIN).fill(null),
    direction: [DEFAULT_DIRECTION.x, DEFAULT_DIRECTION.y],
    style: target.style,
    opacity: target.opacity,
    energy: 0,
    afterglow: 0,
    primary: target.primary,
  };
}

/** Motion/animation state for one caret. */
export class CaretMotion {
  slot: number;
  key: CaretTarget["key"];
  style: CaretStyle;
  corners: [Corner, Corner, Corner, Corner];
  targetGeometry: CursorGeometry | null = null;
  active = false;
  lastFrameAt: number | null = null;
  afterimages: (AfterimageSample | null)[] = new Array(MAX_AFTERIMAGES).fill(null);
  chain: (AfterimageSample | null)[] = new Array(MAX_TRAIL_CHAIN).fill(null);
  lastChainAt: number | null = null;
  lastSampleAt: number | null = null;
  direction: Point = { x: DEFAULT_DIRECTION.x, y: DEFAULT_DIRECTION.y };
  rapidMoves = 0;
  lastMoveAt: number | null = null;
  energy = 0;
  landedAt: number | null = null;

  private constructor(target: CaretTarget) {
    this.slot = target.slot;
    this.key = { ...target.key };
    this.style = target.style;
    this.corners = [
      new Corner(CORNER_POSITIONS[0]),
      new Corner(CORNER_POSITIONS[1]),
      new Corner(CORNER_POSITIONS[2]),
      new Corner(CORNER_POSITIONS[3]),
    ];
  }

  /** State already resting at `target`. */
  static at(target: CaretTarget, now: number): CaretMotion {
    const motion = new CaretMotion(target);
    const geometry = cursorGeometry(target.rect);
    if (geometryIsFinite(geometry)) {
      motion.snap(target.key, target.style, geometry, now);
    }
    return motion;
  }

  /** Moving, or still fading afterimages / chain / afterglow. */
  moving(): boolean {
    return (
      this.active ||
      this.afterimages.some((sample) => sample !== null) ||
      this.chain.some((sample) => sample !== null) ||
      this.landedAt !== null
    );
  }

  /** Current corner positions: top-left, top-right, bottom-right, bottom-left. */
  cornersNow(): Corners {
    return [
      { x: this.corners[0].currentPosition.x, y: this.corners[0].currentPosition.y },
      { x: this.corners[1].currentPosition.x, y: this.corners[1].currentPosition.y },
      { x: this.corners[2].currentPosition.x, y: this.corners[2].currentPosition.y },
      { x: this.corners[3].currentPosition.x, y: this.corners[3].currentPosition.y },
    ];
  }

  /** Advance this caret toward `target` at time `now`. */
  advanceAt(target: CaretTarget, baseParams: MotionParams, now: number): CaretPose {
    const params =
      Math.abs(target.durationScale - 1.0) > F32_EPSILON
        ? scaleMotionParams(baseParams, target.durationScale)
        : baseParams;

    if (this.landedAt !== null && satDiff(now, this.landedAt) >= AFTERGLOW_LIFETIME_MS) {
      this.landedAt = null;
    }

    const geometry = cursorGeometry(target.rect);
    if (!geometryIsFinite(geometry)) {
      this.clear();
      this.key = { ...target.key };
      this.style = target.style;
      return staticTargetPose(target);
    }
    const previous = this.targetGeometry;
    if (previous === null) {
      this.snap(target.key, target.style, geometry, now);
      return staticTargetPose(target);
    }

    const keyChanged =
      this.key.doc !== target.key.doc || this.key.pane !== target.key.pane || this.key.pos !== target.key.pos;
    const styleChanged = this.style !== target.style;
    const boundsChanged = !hasSameBounds(previous, geometry);
    const wasActive = this.active;

    // Corners and time before this frame's advancement, for fixed-interval sampling.
    const beforeCorners = this.cornersNow();
    const beforeAt = this.lastFrameAt;
    const frameElapsed = this.elapsedSinceLastFrame(now);

    let dampingRatio = params.dampingRatio;
    let shouldSample = false;

    if (keyChanged) {
      const previousCenter = geometryCenter(previous);
      const nextCenter = geometryCenter(geometry);
      const travel = { x: nextCenter.x - previousCenter.x, y: nextCenter.y - previousCenter.y };
      if (pointLength(travel) > GEOMETRY_EPSILON) {
        this.direction = normalizePoint(travel);
      }
      dampingRatio = this.dampingForMove(dampingRatio, now);
      this.key = { ...target.key };
      this.style = target.style;
      this.targetGeometry = geometry;
      this.clearAfterimages();
      this.clearChain();
      this.lastChainAt = null;
      this.lastSampleAt = null;
      this.retarget(geometry, params);
      shouldSample = true;
      if (!wasActive) {
        this.lastSampleAt = beforeAt ?? now;
      }
      this.advance(frameElapsed, dampingRatio);
      this.lastFrameAt = now;
    } else if (styleChanged) {
      dampingRatio = this.dampingForMove(dampingRatio, now);
      this.style = target.style;
      this.targetGeometry = geometry;
      this.retarget(geometry, params);
      shouldSample = true;
      if (!wasActive) {
        this.lastSampleAt = beforeAt ?? now;
      }
      this.advance(frameElapsed, dampingRatio);
      this.lastFrameAt = now;
    } else if (boundsChanged) {
      if (wasActive) {
        dampingRatio = this.recentMoveDamping(dampingRatio, now);
        this.remap(previous, geometry);
        if (params.scrollLag > 0) {
          this.applyScrollLag(previous, geometry, params.scrollLag);
        }
        this.targetGeometry = geometry;
        shouldSample = true;
        this.advance(frameElapsed, dampingRatio);
        this.lastFrameAt = now;
      } else if (this.afterimages.some((sample) => sample !== null)) {
        this.remapAfterimages(previous, geometry);
        this.snapCorners(geometry);
        this.targetGeometry = geometry;
        this.lastFrameAt = now;
      } else {
        this.snap(target.key, target.style, geometry, now);
        return staticTargetPose(target);
      }
    } else if (wasActive) {
      dampingRatio = this.recentMoveDamping(dampingRatio, now);
      this.advance(frameElapsed, dampingRatio);
      this.lastFrameAt = now;
      shouldSample = true;
    } else {
      this.lastFrameAt = now;
      this.lastSampleAt = now;
      this.pruneAfterimages(now, params.afterimageCount);
    }

    if (this.active || !params.afterglow) {
      this.landedAt = null;
    } else if (wasActive) {
      this.landedAt = now;
    }
    if (this.active) {
      this.recordChain(beforeCorners, now, params);
    } else {
      this.pruneChain(now);
      this.lastChainAt = null;
    }
    if (shouldSample) {
      const effectiveBeforeAt = beforeAt !== null ? Math.max(beforeAt, now - frameElapsed) : null;
      this.recordSamples(beforeCorners, effectiveBeforeAt, this.cornersNow(), now, params);
    }
    return this.pose(target, geometry, now, params);
  }

  /** Damping for a new move: repeated rapid moves push an underdamped spring toward critical. */
  dampingForMove(base: number, now: number): number {
    const rapid = this.lastMoveAt !== null && satDiff(now, this.lastMoveAt) < RAPID_MOVE_WINDOW_MS;
    this.rapidMoves = rapid ? Math.min(this.rapidMoves + 1, 12) : 1;
    this.lastMoveAt = now;
    return this.rapidDamping(base);
  }

  /** Damping while a move is still in flight, if it began during rapid input. */
  recentMoveDamping(base: number, now: number): number {
    const rapid = this.lastMoveAt !== null && satDiff(now, this.lastMoveAt) < RAPID_MOVE_WINDOW_MS;
    return rapid ? this.rapidDamping(base) : base;
  }

  rapidDamping(base: number): number {
    if (base >= 1.0 || this.rapidMoves <= 1) return base;
    const reduction = Math.min((this.rapidMoves - 1) * RAPID_OVERSHOOT_REDUCTION, 0.85);
    return base + (1.0 - base) * reduction;
  }

  /** Rank corners by leading alignment and retarget all four springs. */
  retarget(geometry: CursorGeometry, params: MotionParams): void {
    this.landedAt = null;
    let maxTravel = 0;
    for (const corner of this.corners) {
      const destination = corner.destination(geometry);
      maxTravel = Math.max(
        maxTravel,
        Math.hypot(destination.x - corner.currentPosition.x, destination.y - corner.currentPosition.y),
      );
    }
    const scale = Math.max(geometry.width, geometry.height, 8.0);
    const predicted = clamp(maxTravel / (scale * 18.0), 0.0, 1.0);
    this.energy = Math.max(this.energy, predicted);

    let retargetParams = params;
    if (params.momentum > 0 && params.trailSize > 0) {
      const boosted = params.trailSize * clamp(1.0 + params.momentum * 0.35 * predicted, 1.0, 2.0);
      retargetParams = { ...params, trailSize: clamp(boosted, 0.0, 3.0) };
    }

    const aligned = this.corners.map((corner, index) => ({
      index,
      alignment: corner.directionAlignment(geometry),
    }));
    aligned.sort((left, right) => left.alignment - right.alignment || left.index - right.index);
    const ranks = [0, 0, 0, 0];
    aligned.forEach((entry, rank) => {
      ranks[entry.index] = rank;
    });
    for (let index = 0; index < 4; index += 1) {
      this.corners[index]!.retarget(geometry, ranks[index]!, retargetParams);
    }
    this.active = this.corners.some((corner) => corner.hasMotion());
  }

  /** Remap an in-flight animation from one target geometry to another (translate + scale). */
  remap(from: CursorGeometry, to: CursorGeometry): void {
    const scaleX = to.width / from.width;
    const scaleY = to.height / from.height;
    for (const corner of this.corners) {
      corner.currentPosition = mapPoint(corner.currentPosition, from, to, scaleX, scaleY);
      corner.targetPosition = corner.destination(to);
      corner.horizontalAnimation.position *= scaleX;
      corner.horizontalAnimation.velocity *= scaleX;
      corner.verticalAnimation.position *= scaleY;
      corner.verticalAnimation.velocity *= scaleY;
    }
    for (const sample of this.afterimages) {
      if (sample !== null) sample.corners = mapCorners(sample.corners, from, to);
    }
    for (const sample of this.chain) {
      if (sample !== null) sample.corners = mapCorners(sample.corners, from, to);
    }
    const direction = normalizePoint({
      x: this.direction.x * scaleX,
      y: this.direction.y * scaleY,
    });
    if (pointLength(direction) > 0) {
      this.direction = direction;
    }
  }

  /** Lag active corners behind a scroll-induced target translation. */
  applyScrollLag(from: CursorGeometry, to: CursorGeometry, lag: number): void {
    const dx = to.origin.x - from.origin.x;
    const dy = to.origin.y - from.origin.y;
    if (Math.abs(dx) < GEOMETRY_EPSILON && Math.abs(dy) < GEOMETRY_EPSILON) return;
    const shiftX = dx * lag;
    const shiftY = dy * lag;
    for (const corner of this.corners) {
      corner.currentPosition.x -= shiftX;
      corner.currentPosition.y -= shiftY;
      corner.horizontalAnimation.position += shiftX;
      corner.verticalAnimation.position += shiftY;
    }
  }

  /** Remap fading afterimages/chain after the animation itself has ended. */
  remapAfterimages(from: CursorGeometry, to: CursorGeometry): void {
    for (const sample of this.afterimages) {
      if (sample !== null) sample.corners = mapCorners(sample.corners, from, to);
    }
    for (const sample of this.chain) {
      if (sample !== null) sample.corners = mapCorners(sample.corners, from, to);
    }
  }

  snapCorners(geometry: CursorGeometry): void {
    for (const corner of this.corners) {
      corner.snap(geometry);
    }
    this.active = false;
  }

  elapsedSinceLastFrame(now: number): number {
    if (this.lastFrameAt === null) return 0;
    return Math.min(Math.max(0, now - this.lastFrameAt), MAX_FRAME_DURATION_MS);
  }

  /** Advance the four corner springs by `elapsedMs`. */
  advance(elapsedMs: number, dampingRatio: number): void {
    const elapsedSeconds = elapsedMs / 1000;
    const geometry = this.targetGeometry;
    const maxTrailDistance = geometry ? Math.max(geometry.width, geometry.height) * MAX_TRAIL_DISTANCE_FACTOR : 0;
    let peakSpeed = 0;
    let active = false;
    for (const corner of this.corners) {
      const moving = corner.update(elapsedSeconds, maxTrailDistance, dampingRatio);
      peakSpeed = Math.max(
        peakSpeed,
        Math.abs(corner.horizontalAnimation.velocity),
        Math.abs(corner.verticalAnimation.velocity),
      );
      active = moving || active;
    }
    this.active = active;
    const actual = clamp(peakSpeed / MOMENTUM_REFERENCE_SPEED, 0.0, 1.0);
    this.energy = actual > this.energy ? actual : this.energy * 0.82 + actual * 0.18;
    if (!this.active && geometry) {
      this.energy = 0;
      for (const corner of this.corners) {
        corner.snap(geometry);
      }
    }
  }

  /** Sample afterimages at a fixed interval, interpolating between the previous and current frame. */
  recordSamples(
    beforeCorners: Corners,
    beforeAt: number | null,
    afterCorners: Corners,
    now: number,
    params: MotionParams,
  ): void {
    this.pruneAfterimages(now, params.afterimageCount);
    if (params.afterimageCount === 0) return;
    if (beforeAt === null) {
      this.lastSampleAt = now;
      return;
    }
    const sampleAt = this.lastSampleAt ?? beforeAt;
    if (sampleAt >= now) return;
    const span = satDiff(now, beforeAt);
    let at = sampleAt + AFTERIMAGE_SAMPLE_INTERVAL_MS;
    let guard = 0;
    while (at <= now && guard < MAX_AFTERIMAGES) {
      guard += 1;
      const fraction = span === 0 ? 1.0 : clamp(satDiff(at, beforeAt) / span, 0.0, 1.0);
      const corners = interpolateCorners(beforeCorners, afterCorners, fraction);
      this.pushAfterimage(corners, at);
      at += AFTERIMAGE_SAMPLE_INTERVAL_MS;
    }
    this.lastSampleAt = at - AFTERIMAGE_SAMPLE_INTERVAL_MS;
    this.pruneAfterimages(now, params.afterimageCount);
  }

  pushAfterimage(corners: Corners, at: number): void {
    if (!cornersAreFinite(corners)) return;
    const newest = this.afterimages[0];
    if (newest != null && cornersMaxDifference(newest.corners, corners) < AFTERIMAGE_MIN_STEP) {
      return;
    }
    for (let index = MAX_AFTERIMAGES - 1; index >= 1; index -= 1) {
      this.afterimages[index] = this.afterimages[index - 1] ?? null;
    }
    this.afterimages[0] = { corners: cloneCorners(corners), at };
  }

  pruneAfterimages(now: number, count: number): void {
    const limit = Math.min(count, MAX_AFTERIMAGES);
    const kept: (AfterimageSample | null)[] = new Array(MAX_AFTERIMAGES).fill(null);
    let written = 0;
    for (const sample of this.afterimages) {
      if (written >= limit) break;
      if (sample !== null && satDiff(now, sample.at) < AFTERIMAGE_LIFETIME_MS && cornersAreFinite(sample.corners)) {
        kept[written] = sample;
        written += 1;
      }
    }
    this.afterimages = kept;
  }

  clearAfterimages(): void {
    this.afterimages = new Array(MAX_AFTERIMAGES).fill(null);
  }

  clearChain(): void {
    this.chain = new Array(MAX_TRAIL_CHAIN).fill(null);
  }

  /** Record the pre-frame corners as a trail chain segment at a fixed cadence. */
  recordChain(beforeCorners: Corners, now: number, params: MotionParams): void {
    if (params.trailChain === 0) {
      this.clearChain();
      this.lastChainAt = null;
      return;
    }
    const due = this.lastChainAt === null || satDiff(now, this.lastChainAt) >= CHAIN_SAMPLE_INTERVAL_MS;
    if (!due) return;
    this.lastChainAt = now;
    if (!cornersAreFinite(beforeCorners)) return;
    for (let index = MAX_TRAIL_CHAIN - 1; index >= 1; index -= 1) {
      this.chain[index] = this.chain[index - 1] ?? null;
    }
    this.chain[0] = { corners: cloneCorners(beforeCorners), at: now };
  }

  pruneChain(now: number): void {
    for (let index = 0; index < this.chain.length; index += 1) {
      const sample = this.chain[index];
      if (sample != null && satDiff(now, sample.at) >= CHAIN_LIFETIME_MS) {
        this.chain[index] = null;
      }
    }
  }

  /** Snap all corners to `geometry` and reset animation state. */
  snap(key: CaretTarget["key"], style: CaretStyle, geometry: CursorGeometry, now: number): void {
    this.snapCorners(geometry);
    this.key = { ...key };
    this.style = style;
    this.targetGeometry = geometry;
    this.lastFrameAt = now;
    this.lastSampleAt = now;
    this.energy = 0;
    this.landedAt = null;
    this.clearAfterimages();
    this.clearChain();
    this.lastChainAt = null;
  }

  clear(): void {
    this.targetGeometry = null;
    this.lastFrameAt = null;
    this.lastSampleAt = null;
    this.active = false;
    this.energy = 0;
    this.landedAt = null;
    for (const corner of this.corners) {
      corner.horizontalAnimation.reset();
      corner.verticalAnimation.reset();
    }
    this.clearAfterimages();
    this.clearChain();
    this.lastChainAt = null;
  }

  pose(target: CaretTarget, geometry: CursorGeometry, now: number, params: MotionParams): CaretPose {
    const afterimages = new Array<CaretAfterimage | null>(MAX_AFTERIMAGES).fill(null);
    const afterimageLifetime = AFTERIMAGE_LIFETIME_MS / 1000;
    const afterimageLimit = Math.min(params.afterimageCount, MAX_AFTERIMAGES);
    for (let index = 0; index < afterimageLimit; index += 1) {
      const sample = this.afterimages[index];
      if (!sample) continue;
      const age = satDiff(now, sample.at) / 1000;
      const remaining = clamp(1.0 - age / afterimageLifetime, 0.0, 1.0);
      if (remaining > 0) {
        afterimages[index] = {
          corners: cloneCorners(sample.corners),
          alpha: AFTERIMAGE_MAX_ALPHA * remaining,
        };
      }
    }

    const afterglow =
      this.landedAt !== null
        ? clamp(1.0 - satDiff(now, this.landedAt) / 1000 / (AFTERGLOW_LIFETIME_MS / 1000), 0.0, 1.0)
        : 0.0;

    const chain = new Array<CaretAfterimage | null>(MAX_TRAIL_CHAIN).fill(null);
    const chainLifetime = CHAIN_LIFETIME_MS / 1000;
    const chainLimit = Math.min(params.trailChain, MAX_TRAIL_CHAIN);
    for (let index = 0; index < chainLimit; index += 1) {
      const sample = this.chain[index];
      if (!sample) continue;
      const age = satDiff(now, sample.at) / 1000;
      const remaining = clamp(1.0 - age / chainLifetime, 0.0, 1.0);
      if (remaining > 0) {
        chain[index] = {
          corners: cloneCorners(sample.corners),
          alpha: CHAIN_MAX_ALPHA * Math.pow(remaining, 1.5),
        };
      }
    }

    return {
      rect: geometryRect(geometry),
      corners: this.active ? this.cornersNow() : undefined,
      afterimages,
      chain,
      direction: [this.direction.x, this.direction.y],
      style: target.style,
      opacity: target.opacity,
      energy: this.energy,
      afterglow,
      primary: target.primary,
    };
  }

  /** Clear frame timing once nothing is moving (keeps state for afterglow/afterimages). */
  settle(): void {
    if (!this.moving()) {
      this.lastFrameAt = null;
      this.lastSampleAt = null;
      this.lastChainAt = null;
    }
  }
}

// --- Caret collection ------------------------------------------------------

/** All carets' motion state plus document/pane-change fade outs. */
export class CaretMotions {
  private motions: CaretMotion[] = [];
  private fades: CaretFade[] = [];

  /** Advance all targets at `now`, returning this frame's poses and fades. */
  advance(targets: CaretTarget[], params: MotionParams, now: number): CaretFrame {
    const frame: CaretFrame = { poses: [], fades: [] };
    this.fades = this.fades.filter((fade) => satDiff(now, fade.at) < FADE_OUT_LIFETIME_MS);

    const old = this.motions;
    this.motions = [];

    for (const target of targets) {
      const position = old.findIndex((motion) => motion.slot === target.slot);
      let motion: CaretMotion;
      if (position >= 0) {
        const previous = old.splice(position, 1)[0]!;
        if (previous.key.doc !== target.key.doc || previous.key.pane !== target.key.pane) {
          const geometry = previous.targetGeometry;
          if (geometry !== null && geometryIsFinite(geometry)) {
            this.fades.push({ corners: previous.cornersNow(), at: now });
          }
          motion = CaretMotion.at(target, now);
        } else {
          motion = previous;
        }
      } else {
        motion = CaretMotion.at(target, now);
      }
      frame.poses.push(motion.advanceAt(target, params, now));
      this.motions.push(motion);
    }

    for (const motion of old) {
      const geometry = motion.targetGeometry;
      if (geometry !== null && geometryIsFinite(geometry)) {
        this.fades.push({ corners: motion.cornersNow(), at: now });
      }
    }

    const fadeLifetime = FADE_OUT_LIFETIME_MS / 1000;
    for (const fade of this.fades) {
      const age = satDiff(now, fade.at) / 1000;
      const remaining = clamp(1.0 - age / fadeLifetime, 0.0, 1.0);
      if (remaining > 0) {
        frame.fades.push({ corners: cloneCorners(fade.corners), alpha: remaining });
      }
    }
    return frame;
  }

  /** Whether any caret is still animating, fading, or lingering. */
  moving(): boolean {
    return this.motions.some((motion) => motion.moving()) || this.fades.length > 0;
  }

  /** Clear all state (carets hidden / config changed). */
  clear(): void {
    this.motions = [];
    this.fades = [];
  }

  /** Clear frame timestamps on settled motions. */
  settle(): void {
    for (const motion of this.motions) motion.settle();
  }
}
