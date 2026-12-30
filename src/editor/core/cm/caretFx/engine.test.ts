import { describe, expect, it } from "vitest";
import {
  CaretMotion,
  CaretMotions,
  DampedSpringAnimation,
  MAX_AFTERIMAGES,
  MAX_TRAIL_CHAIN,
  motionParams,
  type MotionParams,
} from "./engine";
import type { CaretAfterimage, CaretFxConfig, CaretPose, CaretTarget, Corners, Rect } from "./types";

const BASE_CONFIG: CaretFxConfig = {
  enabled: true,
  movement: "gliding",
  durationMs: 120,
  trail: true,
  trailSize: 1,
  afterimage: 0,
  trailGradient: false,
  trailGradientColor: "accent",
  glow: 0,
  glowColor: "",
  spring: "critical",
  springDamping: 0,
  momentum: 0,
  trailTaper: 0,
  highlight: 0,
  softBlink: 0,
  afterglow: 0,
  roundCaps: 0,
  adaptiveGlow: 0,
  autoContrast: 0,
  scrollTrail: 0,
  selectionAnchors: 0,
  trailChain: 0,
  stretch: 0,
  trailCore: 0,
  clickRipple: 0,
  idleBreath: 0,
  speedTint: 0,
  selectionFade: 0,
  cursorColor: "",
  cursorColorDark: "",
  cursorColorLight: "",
  reducedMotion: "off",
  adaptiveQuality: false,
  blink: true,
  blinkPeriodMs: 500,
  blockCaret: false,
};

function makeConfig(overrides: Partial<CaretFxConfig> = {}): CaretFxConfig {
  return { ...BASE_CONFIG, ...overrides };
}

function makeParams(overrides: Partial<MotionParams> = {}): MotionParams {
  return { ...motionParams(makeConfig()), ...overrides };
}

function bar(x: number, y = 0): Rect {
  return { x, y, w: 2, h: 18 };
}

function makeTarget(pos: number, rect: Rect, overrides: Partial<CaretTarget> = {}): CaretTarget {
  return {
    key: { doc: 0, pane: 0, pos },
    slot: 0,
    rect,
    style: "line",
    opacity: 1,
    durationScale: 1,
    primary: true,
    ...overrides,
  };
}

function cornersOf(pose: CaretPose): Corners {
  expect(pose.corners).toBeDefined();
  return pose.corners!;
}

function framesToSettle(
  motion: CaretMotion,
  caret: CaretTarget,
  params: MotionParams,
  startAt: number,
  stepMs = 4,
): number {
  for (let frame = 1; frame <= 300; frame += 1) {
    const pose = motion.advanceAt(caret, params, startAt + frame * stepMs);
    if (pose.corners === undefined && !motion.active) return frame;
  }
  throw new Error("motion did not settle");
}

function countAfterimages(pose: CaretPose): number {
  return pose.afterimages.filter((image) => image !== null).length;
}

describe("DampedSpringAnimation", () => {
  it("matches the analytic critical-damped solution for one step", () => {
    const spring = new DampedSpringAnimation();
    spring.position = 10;
    const elapsed = 0.016;
    const length = 0.12;
    const damping = 1.0;
    spring.update(elapsed, length, damping);

    const rate = 4.0 / length;
    const decay = Math.exp(-rate * elapsed);
    const combined = 10 * rate;
    expect(spring.position).toBeCloseTo((10 + combined * elapsed) * decay, 6);
    expect(spring.velocity).toBeCloseTo(decay * (-10 * rate - combined * elapsed * rate + combined), 6);
  });

  it("converges critically and resets", () => {
    const spring = new DampedSpringAnimation();
    spring.position = 100;
    for (let i = 0; i < 60; i += 1) {
      spring.update(1 / 120, 0.1, 1.0);
    }
    expect(spring.position).toBe(0);
    expect(spring.velocity).toBe(0);
    expect(spring.isSettled()).toBe(true);
  });

  it("bouncy spring overshoots while critical does not", () => {
    const critical = new DampedSpringAnimation();
    critical.position = 100;
    let criticalMin = Infinity;
    for (let i = 0; i < 80; i += 1) {
      critical.update(1 / 120, 0.1, 1.0);
      criticalMin = Math.min(criticalMin, critical.position);
    }
    expect(criticalMin).toBeGreaterThan(-0.01);
    expect(critical.position).toBe(0);
    expect(critical.velocity).toBe(0);

    const bouncy = new DampedSpringAnimation();
    bouncy.position = 100;
    let bouncyMin = Infinity;
    for (let i = 0; i < 80; i += 1) {
      bouncy.update(1 / 120, 0.1, 0.62);
      bouncyMin = Math.min(bouncyMin, bouncy.position);
    }
    expect(bouncyMin).toBeLessThan(-0.1);
    expect(bouncy.position).toBe(0);
    expect(bouncy.velocity).toBe(0);
  });

  it("overdamped spring does not overshoot", () => {
    const spring = new DampedSpringAnimation();
    spring.position = 100;
    for (let i = 0; i < 120; i += 1) {
      spring.update(1 / 120, 0.1, 2.0);
      expect(spring.position).toBeGreaterThanOrEqual(-0.01);
    }
    expect(spring.position).toBe(0);
    expect(spring.velocity).toBe(0);
  });
});

describe("motionParams", () => {
  it("derives durations, damping, trail and quality from config", () => {
    const gliding = motionParams(makeConfig());
    expect(gliding.animationLength).toBeCloseTo(0.12, 6);
    expect(gliding.shortAnimationLength).toBeCloseTo(0.048, 6);
    expect(gliding.snapAnimationLength).toBeCloseTo(0.0192, 6);
    expect(gliding.dampingRatio).toBeCloseTo(1.0, 6);
    expect(gliding.trailSize).toBe(1);
    expect(gliding.afterimageCount).toBe(0);
    expect(gliding.momentum).toBe(0);
    expect(gliding.scrollLag).toBe(0);
    expect(gliding.afterglow).toBe(false);
    expect(gliding.trailChain).toBe(0);

    const snappy = motionParams(makeConfig({ movement: "snappy" }));
    expect(snappy.animationLength).toBeCloseTo(0.066, 6);
    expect(snappy.dampingRatio).toBeCloseTo(1.35, 6);

    const bouncy = motionParams(makeConfig({ spring: "bouncy" }));
    expect(bouncy.dampingRatio).toBeCloseTo(0.62, 6);

    const custom = motionParams(makeConfig({ springDamping: 2.5 }));
    expect(custom.dampingRatio).toBeCloseTo(2.5, 6);
    const customSnappy = motionParams(makeConfig({ springDamping: 2.5, movement: "snappy" }));
    expect(customSnappy.dampingRatio).toBeCloseTo(2.85, 6);
    const capped = motionParams(makeConfig({ springDamping: 4.9, movement: "snappy" }));
    expect(capped.dampingRatio).toBeCloseTo(5.0, 6);
  });

  it("handles trail toggle and clamping", () => {
    expect(motionParams(makeConfig({ trail: false })).trailSize).toBe(0);
    expect(motionParams(makeConfig({ trailSize: 9 })).trailSize).toBe(3);
  });

  it("scales afterimage count by quality and clamps 1..12", () => {
    expect(motionParams(makeConfig({ afterimage: 0 }), { quality: 0.5 }).afterimageCount).toBe(0);
    expect(motionParams(makeConfig({ afterimage: 5 }), { quality: 0.5 }).afterimageCount).toBe(3);
    expect(motionParams(makeConfig({ afterimage: 1 }), { quality: 0.1 }).afterimageCount).toBe(1);
    expect(motionParams(makeConfig({ afterimage: 12 }), { quality: 2 }).afterimageCount).toBe(12);
    expect(motionParams(makeConfig({ afterimage: 4 })).afterimageCount).toBe(4);
  });

  it("derives scroll lag, afterglow, momentum and chain", () => {
    const scroll = motionParams(makeConfig({ scrollTrail: 0.8 }), { scrollLag: true });
    expect(scroll.scrollLag).toBeCloseTo(0.24, 6);
    expect(motionParams(makeConfig({ scrollTrail: 0 }), { scrollLag: true }).scrollLag).toBe(0);
    expect(motionParams(makeConfig({ scrollTrail: 0.8 })).scrollLag).toBe(0);

    const extras = motionParams(makeConfig({ trailChain: 9, afterglow: 1, momentum: 5 }));
    expect(extras.trailChain).toBe(4);
    expect(extras.afterglow).toBe(true);
    expect(extras.momentum).toBe(2);
  });

  it("reduced motion disables effects and snaps the caret immediately", () => {
    const reduced = motionParams(makeConfig({ afterimage: 5, trailChain: 3, afterglow: 1, momentum: 1 }), {
      reduced: true,
    });
    expect(reduced.trailSize).toBe(0);
    expect(reduced.afterimageCount).toBe(0);
    expect(reduced.trailChain).toBe(0);
    expect(reduced.afterglow).toBe(false);
    expect(reduced.momentum).toBe(0);

    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), 1000);
    const pose = motion.advanceAt(makeTarget(1, bar(80, 0)), reduced, 1016);
    expect(pose.corners).toBeUndefined();
    expect(pose.rect).toEqual(bar(80, 0));
    expect(motion.moving()).toBe(false);
  });
});

describe("CaretMotion", () => {
  it("snaps to the target on the first frame", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(4, 6)), now);
    expect(motion.moving()).toBe(false);

    const pose = motion.advanceAt(makeTarget(0, bar(4, 6)), makeParams(), now);
    expect(pose.rect).toEqual(bar(4, 6));
    expect(pose.corners).toBeUndefined();
    expect(pose.afterimages).toHaveLength(MAX_AFTERIMAGES);
    expect(pose.afterimages.every((image) => image === null)).toBe(true);
    expect(pose.chain).toHaveLength(MAX_TRAIL_CHAIN);
    expect(pose.chain.every((image) => image === null)).toBe(true);
    expect(pose.direction).toEqual([1, 0]);
    expect(pose.style).toBe("line");
    expect(pose.opacity).toBe(1);
    expect(pose.energy).toBe(0);
    expect(pose.afterglow).toBe(0);
    expect(pose.primary).toBe(true);
  });

  it("produces corners on a horizontal move and settles at the target", () => {
    const now = 1000;
    const params = makeParams();
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);

    const start = motion.advanceAt(makeTarget(1, bar(8, 0)), params, now);
    expect(start.rect.x).toBe(8);
    const startCorners = cornersOf(start);
    expect(startCorners[0]).toEqual({ x: 0, y: 0 });
    expect(startCorners[1]).toEqual({ x: 2, y: 0 });
    expect(startCorners[2]).toEqual({ x: 2, y: 18 });
    expect(startCorners[3]).toEqual({ x: 0, y: 18 });

    const moving = motion.advanceAt(makeTarget(1, bar(8, 0)), params, now + 16);
    const moved = cornersOf(moving);
    expect(moving.rect).toEqual(bar(8, 0));
    // Leading right corners arrive first, trailing left corners lag: the caret stretches.
    expect(moved[1].x).toBeGreaterThan(moved[0].x + 2.0);
    expect(moved[2].x).toBeGreaterThan(moved[3].x + 2.0);
    expect(moved[3].x).toBeLessThan(8);
    expect(moving.direction[0]).toBeCloseTo(1, 2);
    expect(moving.direction[1]).toBeCloseTo(0, 2);

    let pose = moving;
    for (let frame = 2; frame < 40; frame += 1) {
      pose = motion.advanceAt(makeTarget(1, bar(8, 0)), params, now + frame * 16);
    }
    expect(pose.corners).toBeUndefined();
    expect(pose.rect).toEqual(bar(8, 0));
    expect(motion.moving()).toBe(false);
  });

  it("finishes a short horizontal move faster than a big jump", () => {
    const now = 1000;
    const params = makeParams();

    const shortMotion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    shortMotion.advanceAt(makeTarget(1, bar(8, 0)), params, now);
    const bigMotion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    bigMotion.advanceAt(makeTarget(1, bar(400, 0)), params, now);

    expect(shortMotion.corners[0].animationLength).toBeCloseTo(0.048, 5);
    expect(bigMotion.corners[0].animationLength).toBeCloseTo(0.12, 5);
    expect(shortMotion.corners[0].animationLength).toBeLessThan(bigMotion.corners[0].animationLength);

    const shortFrames = framesToSettle(shortMotion, makeTarget(1, bar(8, 0)), params, now);
    const bigFrames = framesToSettle(bigMotion, makeTarget(1, bar(400, 0)), params, now);
    expect(shortFrames).toBeLessThan(bigFrames);
  });

  it("animates style changes from the old corners to the new shape", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(10, 0)), now);
    const block = makeTarget(0, { x: 10, y: 0, w: 8, h: 18 }, { style: "block" });
    const pose = motion.advanceAt(block, makeParams(), now + 16);
    expect(pose.style).toBe("block");
    expect(pose.corners).toBeDefined();
    expect(motion.moving()).toBe(true);
  });

  it("uses shorter damping-boosted params for snappy movement", () => {
    const now = 1000;
    const gliding = makeParams();
    const snappy = motionParams(makeConfig({ movement: "snappy" }));

    const a = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    a.advanceAt(makeTarget(1, bar(60, 0)), gliding, now);
    const b = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    b.advanceAt(makeTarget(1, bar(60, 0)), snappy, now);

    expect(b.corners[0].animationLength).toBeLessThan(a.corners[0].animationLength);
    const glidingFrames = framesToSettle(a, makeTarget(1, bar(60, 0)), gliding, now);
    const snappyFrames = framesToSettle(b, makeTarget(1, bar(60, 0)), snappy, now);
    expect(snappyFrames).toBeLessThan(glidingFrames);
  });

  it("records afterimages at fixed intervals and decays them", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    const params = makeParams({ afterimageCount: 12 });

    const first = motion.advanceAt(makeTarget(1, bar(120, 0)), params, now);
    expect(countAfterimages(first)).toBe(0);

    let pose = first;
    let maxCount = 0;
    let at80ms: CaretPose | null = null;
    for (let frame = 1; frame <= 60; frame += 1) {
      pose = motion.advanceAt(makeTarget(1, bar(120, 0)), params, now + frame * 8);
      maxCount = Math.max(maxCount, countAfterimages(pose));
      if (frame === 10) at80ms = pose;
      for (const image of pose.afterimages) {
        if (image !== null) expect(image.alpha).toBeLessThanOrEqual(0.25 + 1e-9);
      }
    }
    expect(maxCount).toBeGreaterThanOrEqual(4);
    expect(pose.afterimages.every((image) => image === null)).toBe(true);
    expect(motion.moving()).toBe(false);

    // At 80 ms. samples exist at 15, 30, 45, 60 and 75 ms: spacing is 15 ms and
    // alpha falls linearly over the 180 ms lifetime (0.25 * 15 / 180 per step).
    const images = at80ms!.afterimages.filter((img) => img !== null) as CaretAfterimage[];
    expect(images.length).toBe(5);
    for (let index = 1; index < images.length; index += 1) {
      const drop = images[index - 1]!.alpha - images[index]!.alpha;
      expect(drop).toBeCloseTo(0.25 * (15 / 180), 4);
    }
  });

  it("samples afterimages at the same cadence regardless of frame rate", () => {
    function countSamples(stepMs: number): number {
      const now = 1000;
      const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
      const params = makeParams({ afterimageCount: 12 });
      motion.advanceAt(makeTarget(1, bar(120, 0)), params, now);
      let seen = 0;
      let time = 0;
      while (time < 120) {
        time += stepMs;
        const pose = motion.advanceAt(makeTarget(1, bar(120, 0)), params, now + time);
        seen = Math.max(seen, countAfterimages(pose));
      }
      return seen;
    }
    const at60Hz = countSamples(16);
    const at144Hz = countSamples(7);
    expect(at60Hz).toBeGreaterThanOrEqual(3);
    expect(at144Hz).toBeGreaterThanOrEqual(3);
    expect(Math.abs(at60Hz - at144Hz)).toBeLessThanOrEqual(2);
  });

  it("pads afterimages to 12 entries when fewer are configured", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    const params = makeParams({ afterimageCount: 3 });
    motion.advanceAt(makeTarget(1, bar(120, 0)), params, now);
    let pose = motion.advanceAt(makeTarget(1, bar(120, 0)), params, now + 16);
    for (let frame = 3; frame <= 12; frame += 1) {
      pose = motion.advanceAt(makeTarget(1, bar(120, 0)), params, now + frame * 8);
    }
    expect(pose.afterimages).toHaveLength(MAX_AFTERIMAGES);
    for (let index = 3; index < MAX_AFTERIMAGES; index += 1) {
      expect(pose.afterimages[index]).toBeNull();
    }
    expect(countAfterimages(pose)).toBeLessThanOrEqual(3);
  });

  it("records a lagged trail chain and decays it after settling", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    const params = makeParams({ trailChain: 4 });

    const first = motion.advanceAt(makeTarget(1, bar(80, 0)), params, now);
    expect(first.chain.filter((entry) => entry !== null)).toHaveLength(1);
    expect(first.chain[0]!.corners[0].x).toBeCloseTo(0, 5);

    let pose = first;
    for (let frame = 1; frame <= 4; frame += 1) {
      const before = motion.cornersNow();
      pose = motion.advanceAt(makeTarget(1, bar(80, 0)), params, now + frame * 16);
      expect(pose.corners).toBeDefined();
      // Newest chain segment is the corners from the start of this frame.
      expect(pose.chain[0]!.corners[0].x).toBeCloseTo(before[0].x, 5);
      expect(pose.chain[0]!.corners[0].y).toBeCloseTo(before[0].y, 5);
    }
    expect(pose.chain.filter((entry) => entry !== null)).toHaveLength(4);
    expect(pose.chain[0]!.alpha).toBeCloseTo(0.42, 5);
    const older = pose.chain[1]!;
    expect(older.alpha).toBeLessThan(pose.chain[0]!.alpha);
    expect(older.alpha).toBeCloseTo(0.42 * Math.pow(1 - 16 / 180, 1.5), 5);

    let at = now + 4 * 16;
    let lastPose = pose;
    for (let frame = 0; frame < 200; frame += 1) {
      at += 16;
      lastPose = motion.advanceAt(makeTarget(1, bar(80, 0)), params, at);
      if (lastPose.corners === undefined && !motion.active) break;
    }
    const expired = motion.advanceAt(makeTarget(1, bar(80, 0)), params, at + 200);
    expect(expired.chain.every((entry) => entry === null)).toBe(true);
    expect(motion.moving()).toBe(false);
  });

  it("increases damping on repeated rapid moves", () => {
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), 1000);
    const bouncy = 0.62;
    const first = motion.dampingForMove(bouncy, 1000);
    expect(first).toBeCloseTo(0.62, 6);
    expect(motion.rapidMoves).toBe(1);

    let damping = first;
    for (let step = 1; step <= 5; step += 1) {
      damping = motion.dampingForMove(bouncy, 1000 + step * 40);
    }
    expect(motion.rapidMoves).toBe(6);
    expect(damping).toBeGreaterThan(first + 0.2);
    expect(damping).toBeLessThanOrEqual(1);
    expect(damping).toBeCloseTo(0.62 + (1 - 0.62) * 0.85, 6);

    // Outside the 150 ms window the count resets.
    expect(motion.dampingForMove(bouncy, 1000 + 5 * 40 + 200)).toBeCloseTo(0.62, 6);
    expect(motion.rapidMoves).toBe(1);

    // A critical spring stays critical regardless of rapid moves.
    expect(motion.dampingForMove(1.0, 1000 + 5 * 40 + 220)).toBe(1.0);
  });

  it("counts rapid moves across key changes during flight", () => {
    const now = 1000;
    const params = makeParams({ dampingRatio: 0.62 });
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(40, 0)), params, now);
    expect(motion.rapidMoves).toBe(1);
    motion.advanceAt(makeTarget(2, bar(80, 0)), params, now + 40);
    expect(motion.rapidMoves).toBe(2);
    motion.advanceAt(makeTarget(3, bar(120, 0)), params, now + 80);
    expect(motion.rapidMoves).toBe(3);
    motion.advanceAt(makeTarget(4, bar(160, 0)), params, now + 280);
    expect(motion.rapidMoves).toBe(1);
  });

  it("remaps an active animation on translation without restarting", () => {
    const now = 1000;
    const params = makeParams();
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(40, 0)), params, now);
    const before = cornersOf(motion.advanceAt(makeTarget(1, bar(40, 0)), params, now + 16));
    const pose = motion.advanceAt(makeTarget(1, bar(40, 20)), params, now + 16);
    const moved = cornersOf(pose);
    expect(motion.moving()).toBe(true);
    for (let index = 0; index < 4; index += 1) {
      expect(moved[index]!.y).toBeCloseTo(before[index]!.y + 20, 1);
      expect(moved[index]!.x).toBeCloseTo(before[index]!.x, 1);
    }
  });

  it("scales an active animation when the target geometry resizes", () => {
    const now = 1000;
    const params = makeParams();
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(40, 0)), params, now);
    const before = cornersOf(motion.advanceAt(makeTarget(1, bar(40, 0)), params, now + 16));
    const pose = motion.advanceAt(makeTarget(1, { x: 80, y: 0, w: 4, h: 36 }), params, now + 16);
    const scaled = cornersOf(pose);
    expect(motion.moving()).toBe(true);
    for (let index = 0; index < 4; index += 1) {
      expect(scaled[index]!.x).toBeCloseTo(before[index]!.x * 2, 1);
      expect(scaled[index]!.y).toBeCloseTo(before[index]!.y * 2, 1);
    }
  });

  it("remaps residual afterimages when bounds change after landing", () => {
    const now = 1000;
    const params = makeParams({ afterimageCount: 6 });
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(60, 0)), params, now);

    let at = now;
    let inactivePose: CaretPose | null = null;
    for (let frame = 1; frame < 100; frame += 1) {
      at = now + frame * 8;
      const pose = motion.advanceAt(makeTarget(1, bar(60, 0)), params, at);
      if (!motion.active && countAfterimages(pose) > 0) {
        inactivePose = pose;
        break;
      }
    }
    expect(inactivePose).not.toBeNull();
    const newest = inactivePose!.afterimages[0]!;
    expect(newest).not.toBeNull();

    const remapped = motion.advanceAt(makeTarget(1, { x: 120, y: 0, w: 4, h: 36 }), params, at + 8);
    expect(remapped.corners).toBeUndefined();
    const images = remapped.afterimages.filter((image): image is CaretAfterimage => image !== null);
    expect(images.length).toBeGreaterThan(0);
    const firstImage = images[0]!;
    // Old geometry x=60,w=2 -> new x=120,w=4 maps leading edge x to 2*x.
    expect(firstImage.corners[0].x).toBeCloseTo(newest.corners[0].x * 2, 1);
    expect(firstImage.corners[1].x).toBeCloseTo(newest.corners[1].x * 2, 1);
    expect(firstImage.corners[2].y).toBeCloseTo(newest.corners[2].y * 2, 1);
  });

  it("snaps on bounds change when no animation or afterimages are present", () => {
    const now = 1000;
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    const pose = motion.advanceAt(makeTarget(0, bar(0, 20)), makeParams(), now + 16);
    expect(pose.corners).toBeUndefined();
    expect(pose.rect).toEqual(bar(0, 20));
    expect(motion.moving()).toBe(false);
  });

  it("offsets active corners by scroll lag when the target scrolls", () => {
    const now = 1000;
    const params = makeParams();
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(40, 0)), params, now);
    const before = cornersOf(motion.advanceAt(makeTarget(1, bar(40, 0)), params, now + 16));

    const lagged = makeParams({ scrollLag: 0.3 });
    const pose = motion.advanceAt(makeTarget(1, bar(40, 20)), lagged, now + 16);
    const after = cornersOf(pose);
    // Translation is 20 px; lag keeps corners 6 px behind -> 14 px delta.
    expect(Math.abs(after[0].y - before[0].y - 14)).toBeLessThan(1);
  });

  it("clamps the trail to 100x the longest caret edge", () => {
    const now = 1000;
    const params = makeParams();
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(5000, 0)), params, now);
    const pose = motion.advanceAt(makeTarget(1, bar(5000, 0)), params, now + 16);
    const corners = cornersOf(pose);
    for (const corner of corners) {
      expect(5000 - corner.x).toBeLessThanOrEqual(1800 + 0.01);
      expect(corner.x).toBeGreaterThan(3000);
    }
  });

  it("caps a single frame's advance at 33 ms", () => {
    const now = 1000;
    const params = makeParams();
    const shortStep = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    shortStep.advanceAt(makeTarget(1, bar(200, 0)), params, now);
    const longGap = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    longGap.advanceAt(makeTarget(1, bar(200, 0)), params, now);

    const at33 = shortStep.advanceAt(makeTarget(1, bar(200, 0)), params, now + 33);
    const at500 = longGap.advanceAt(makeTarget(1, bar(200, 0)), params, now + 500);
    const c33 = cornersOf(at33);
    const c500 = cornersOf(at500);
    for (let index = 0; index < 4; index += 1) {
      expect(c500[index]!.x).toBeCloseTo(c33[index]!.x, 5);
      expect(c500[index]!.y).toBeCloseTo(c33[index]!.y, 5);
    }
  });

  it("boosts trail length and energy with momentum on fast moves", () => {
    const now = 1000;
    const plain = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    plain.advanceAt(makeTarget(1, bar(100, 0)), makeParams(), now);
    const boosted = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    boosted.advanceAt(makeTarget(1, bar(100, 0)), makeParams({ momentum: 1.5 }), now);

    expect(plain.energy).toBeGreaterThan(0.2);
    expect(boosted.energy).toBeGreaterThan(0.2);
    expect(boosted.corners[0].animationLength).toBeGreaterThan(plain.corners[0].animationLength);
  });

  it("decays landing afterglow after the caret settles", () => {
    const now = 1000;
    const params = makeParams({ afterglow: true });
    const motion = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    motion.advanceAt(makeTarget(1, bar(8, 0)), params, now);

    let landedAt: number | null = null;
    let peak = 0;
    const samples: { at: number; value: number }[] = [];
    for (let frame = 1; frame < 90; frame += 1) {
      const at = now + frame * 8;
      const pose = motion.advanceAt(makeTarget(1, bar(8, 0)), params, at);
      if (pose.corners === undefined && pose.afterglow > 0) {
        if (landedAt === null) landedAt = at;
        peak = Math.max(peak, pose.afterglow);
        samples.push({ at, value: pose.afterglow });
      }
    }
    expect(landedAt).not.toBeNull();
    expect(peak).toBeCloseTo(1, 5);
    expect(samples.length).toBeGreaterThan(3);
    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index]!.value).toBeLessThan(samples[index - 1]!.value);
    }

    const expired = motion.advanceAt(makeTarget(1, bar(8, 0)), params, landedAt! + 240);
    expect(expired.afterglow).toBe(0);
    expect(motion.moving()).toBe(false);
  });

  it("shortens motion for selection-anchor durationScale 0.65", () => {
    const now = 1000;
    const params = makeParams();
    const plain = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    plain.advanceAt(makeTarget(1, bar(40, 0)), params, now);
    const anchor = makeTarget(1, bar(40, 0), { durationScale: 0.65, opacity: 0.45 });
    const quick = CaretMotion.at(makeTarget(0, bar(0, 0)), now);
    const pose = quick.advanceAt(anchor, params, now);

    expect(quick.corners[0].animationLength).toBeCloseTo(plain.corners[0].animationLength * 0.65, 6);
    expect(quick.corners[1].animationLength).toBeCloseTo(plain.corners[1].animationLength * 0.65, 6);
    expect(pose.opacity).toBe(0.45);

    const plainFrames = framesToSettle(plain, makeTarget(1, bar(40, 0)), params, now);
    const quickFrames = framesToSettle(quick, anchor, params, now);
    expect(quickFrames).toBeLessThan(plainFrames);
  });
});

describe("CaretMotions", () => {
  it("snaps new carets and preserves primary flags across slots", () => {
    const motions = new CaretMotions();
    const params = makeParams();
    const primary = makeTarget(0, bar(0, 0), { slot: 0, primary: true });
    const secondary = makeTarget(0, bar(20, 0), { slot: 1, primary: false });
    const frame = motions.advance([primary, secondary], params, 1000);
    expect(frame.poses).toHaveLength(2);
    expect(frame.poses.map((pose) => pose.primary)).toEqual([true, false]);
    expect(frame.poses.every((pose) => pose.corners === undefined)).toBe(true);
    expect(frame.fades).toHaveLength(0);

    const movedSecondary = makeTarget(1, bar(40, 0), { slot: 1, primary: false });
    const frame2 = motions.advance([primary, movedSecondary], params, 1016);
    expect(frame2.poses[0]!.corners).toBeUndefined();
    expect(frame2.poses[1]!.corners).toBeDefined();
    expect(frame2.poses[1]!.primary).toBe(false);
    expect(frame2.poses[1]!.rect).toEqual(bar(40, 0));
  });

  it("fades the old corners on document/pane changes and starts a fresh motion", () => {
    const motions = new CaretMotions();
    const params = makeParams();
    motions.advance([makeTarget(0, bar(0, 0))], params, 1000);

    const other = makeTarget(1, bar(40, 0), { key: { doc: 1, pane: 0, pos: 1 } });
    const frame = motions.advance([other], params, 1016);
    expect(frame.poses).toHaveLength(1);
    expect(frame.poses[0]!.corners).toBeUndefined();
    expect(frame.poses[0]!.rect).toEqual(bar(40, 0));
    expect(frame.fades).toHaveLength(1);
    expect(frame.fades[0]!.alpha).toBeCloseTo(1, 5);
    expect(frame.fades[0]!.corners[0]).toEqual({ x: 0, y: 0 });
    expect(frame.fades[0]!.corners[2]).toEqual({ x: 2, y: 18 });

    const mid = motions.advance([other], params, 1016 + 60);
    expect(mid.fades).toHaveLength(1);
    expect(mid.fades[0]!.alpha).toBeCloseTo(0.5, 5);

    const gone = motions.advance([other], params, 1016 + 140);
    expect(gone.fades).toHaveLength(0);

    // Pane change also fades.
    const pane = makeTarget(1, bar(40, 0), { key: { doc: 1, pane: 1, pos: 1 } });
    const paneFrame = motions.advance([pane], params, 1016 + 150);
    expect(paneFrame.fades).toHaveLength(1);
    expect(paneFrame.poses[0]!.corners).toBeUndefined();
  });

  it("fades the in-flight corners when the document changes mid-move", () => {
    const motions = new CaretMotions();
    const params = makeParams();
    motions.advance([makeTarget(0, bar(0, 0))], params, 1000);
    const mid = motions.advance([makeTarget(1, bar(40, 0))], params, 1016);
    const midCorners = cornersOf(mid.poses[0]!);

    const switched = motions.advance([makeTarget(2, bar(80, 0), { key: { doc: 1, pane: 0, pos: 2 } })], params, 1032);
    expect(switched.poses[0]!.corners).toBeUndefined();
    expect(switched.poses[0]!.rect).toEqual(bar(80, 0));
    expect(switched.fades).toHaveLength(1);
    expect(switched.fades[0]!.corners).toEqual(midCorners);
    expect(switched.fades[0]!.alpha).toBeCloseTo(1, 5);
  });

  it("fades removed carets for 120 ms", () => {
    const motions = new CaretMotions();
    const params = makeParams();
    motions.advance([makeTarget(0, bar(10, 20))], params, 1000);
    const removed = motions.advance([], params, 1016);
    expect(removed.poses).toHaveLength(0);
    expect(removed.fades).toHaveLength(1);
    expect(removed.fades[0]!.corners[0]).toEqual({ x: 10, y: 20 });
    expect(removed.fades[0]!.corners[2]).toEqual({ x: 12, y: 38 });
    expect(removed.fades[0]!.alpha).toBeCloseTo(1, 5);
    expect(motions.moving()).toBe(true);

    const expired = motions.advance([], params, 1016 + 130);
    expect(expired.fades).toHaveLength(0);
    expect(motions.moving()).toBe(false);
  });

  it("clear drops state and settle clears frame timing at rest", () => {
    const motions = new CaretMotions();
    const params = makeParams();
    motions.advance([makeTarget(0, bar(0, 0))], params, 1000);
    motions.advance([makeTarget(1, bar(40, 0))], params, 1016);
    expect(motions.moving()).toBe(true);

    motions.clear();
    expect(motions.moving()).toBe(false);
    const after = motions.advance([makeTarget(1, bar(40, 0))], params, 1032);
    expect(after.poses[0]!.corners).toBeUndefined();
    expect(after.fades).toHaveLength(0);

    const rest = CaretMotion.at(makeTarget(0, bar(0, 0)), 2000);
    expect(rest.lastFrameAt).toBe(2000);
    expect(rest.lastSampleAt).toBe(2000);
    rest.settle();
    expect(rest.lastFrameAt).toBeNull();
    expect(rest.lastSampleAt).toBeNull();
    expect(rest.lastChainAt).toBeNull();
  });
});
