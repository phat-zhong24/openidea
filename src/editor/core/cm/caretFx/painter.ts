import { css, mix, parseColor, withAlpha } from "./color";
import type {
  CaretFrame,
  CaretFxConfig,
  CaretPose,
  CaretStyle,
  CaretTheme,
  Color,
  Corners,
  PaintOptions,
  Point,
  Rect,
} from "./types";

const clamp = (v: number, min: number, max: number): number => {
  if (Number.isNaN(v)) return min;
  return Math.min(max, Math.max(min, v));
};

const WHITE: Color = { r: 1, g: 1, b: 1, a: 1 };

function cloneCorners(corners: Corners): Corners {
  return [
    { x: corners[0].x, y: corners[0].y },
    { x: corners[1].x, y: corners[1].y },
    { x: corners[2].x, y: corners[2].y },
    { x: corners[3].x, y: corners[3].y },
  ];
}

function normalizedDirection(direction: [number, number]): [number, number] | null {
  const [dx, dy] = direction;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length <= 1e-4) return null;
  return [dx / length, dy / length];
}

/** Corners of an axis-aligned rectangle: top-left, top-right, bottom-right, bottom-left. */
export function rectCorners(rect: Rect): Corners {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
}

/** Axis-aligned bounding box of four corners. */
export function cornersBounds(corners: Corners): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Whether the quad's bounding box strictly overlaps the target rect (Winc's rule for drawing the target). */
export function cornersOverlapTarget(target: Rect, corners: Corners): boolean {
  const bounds = cornersBounds(corners);
  return (
    bounds.x < target.x + target.w &&
    target.x < bounds.x + bounds.w &&
    bounds.y < target.y + target.h &&
    target.y < bounds.y + bounds.h
  );
}

/**
 * Pull the two trailing corners inward toward their midpoint, tapering the tail
 * of the trail along the movement direction.
 */
export function taperQuad(corners: Corners, direction: [number, number], strength: number): Corners {
  if (!(strength > 0)) return cloneCorners(corners);
  const dir = normalizedDirection(direction);
  if (!dir) return cloneCorners(corners);
  const [dx, dy] = dir;
  const order = corners.map((p, index) => ({ index, proj: p.x * dx + p.y * dy })).sort((a, b) => a.proj - b.proj);
  const a = order[0]!.index;
  const b = order[1]!.index;
  const first = corners[a]!;
  const second = corners[b]!;
  const midpoint: Point = {
    x: (first.x + second.x) * 0.5,
    y: (first.y + second.y) * 0.5,
  };
  const factor = clamp(strength * 0.65, 0, 0.85);
  const out = cloneCorners(corners);
  for (const index of [a, b]) {
    const source = corners[index]!;
    out[index] = {
      x: source.x + (midpoint.x - source.x) * factor,
      y: source.y + (midpoint.y - source.y) * factor,
    };
  }
  return out;
}

/** Stretch a quad along the movement direction and slightly narrow it across. */
export function stretchQuad(corners: Corners, direction: [number, number], amount: number): Corners {
  if (!(amount > 0)) return cloneCorners(corners);
  const dir = normalizedDirection(direction);
  if (!dir) return cloneCorners(corners);
  const [dx, dy] = dir;
  let cx = 0;
  let cy = 0;
  for (const p of corners) {
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;
  const along = 1 + 0.3 * amount;
  const across = Math.max(1 - 0.12 * amount, 0.55);
  const out: Point[] = corners.map(({ x, y }) => {
    const rx = x - cx;
    const ry = y - cy;
    const a = rx * dx + ry * dy;
    const b = rx * -dy + ry * dx;
    return {
      x: cx + dx * a * along + -dy * b * across,
      y: cy + dy * a * along + dx * b * across,
    };
  });
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

/** Stretch a target rectangle along the movement direction (used for the caret body). */
export function stretchRect(rect: Rect, direction: [number, number], amount: number): Rect {
  if (!(amount > 0)) return { ...rect };
  const dir = normalizedDirection(direction);
  if (!dir) return { ...rect };
  const [dx, dy] = dir;
  const scaleX = clamp(1 + 0.28 * amount * Math.abs(dx) - 0.1 * amount * Math.abs(dy), 0.75, 1.35);
  const scaleY = clamp(1 + 0.28 * amount * Math.abs(dy) - 0.1 * amount * Math.abs(dx), 0.75, 1.35);
  const cx = rect.x + rect.w * 0.5;
  const cy = rect.y + rect.h * 0.5;
  const w = rect.w * scaleX;
  const h = rect.h * scaleY;
  return { x: cx - w * 0.5, y: cy - h * 0.5, w, h };
}

/** Narrow a quad across the movement direction (used for the two-layer trail core). */
export function narrowQuad(corners: Corners, direction: [number, number], scale: number): Corners {
  const k = clamp(scale, 0.05, 1);
  let cx = 0;
  let cy = 0;
  for (const p of corners) {
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;
  const dir = normalizedDirection(direction);
  if (!dir) {
    return [
      { x: cx + (corners[0].x - cx) * k, y: cy + (corners[0].y - cy) * k },
      { x: cx + (corners[1].x - cx) * k, y: cy + (corners[1].y - cy) * k },
      { x: cx + (corners[2].x - cx) * k, y: cy + (corners[2].y - cy) * k },
      { x: cx + (corners[3].x - cx) * k, y: cy + (corners[3].y - cy) * k },
    ];
  }
  const [dx, dy] = dir;
  const out: Point[] = corners.map(({ x, y }) => {
    const rx = x - cx;
    const ry = y - cy;
    const a = rx * dx + ry * dy;
    const b = (rx * -dy + ry * dx) * k;
    return { x: cx + dx * a - dy * b, y: cy + dy * a + dx * b };
  });
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

/**
 * Expand a convex quad outward by `distance` pixels using mitered corners.
 * Degenerate shapes fall back to radial/unchanged points so the result is always finite.
 */
export function offsetConvexQuad(corners: Corners, distance: number): Corners {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % 4]!;
    area += a.x * b.y - b.x * a.y;
  }
  const orientation = area >= 0 ? 1 : -1;
  let cx = 0;
  let cy = 0;
  for (const p of corners) {
    cx += p.x;
    cy += p.y;
  }
  cx /= 4;
  cy /= 4;

  const fallback = (corner: Point): Point => {
    const dx = corner.x - cx;
    const dy = corner.y - cy;
    const length = Math.hypot(dx, dy);
    if (length > 1e-4 && Number.isFinite(length)) {
      return { x: corner.x + (dx / length) * distance, y: corner.y + (dy / length) * distance };
    }
    return { x: corner.x, y: corner.y };
  };
  const normal = (a: Point, b: Point): [number, number] => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length > 1e-4 && Number.isFinite(length)) {
      return [(dy / length) * orientation, (-dx / length) * orientation];
    }
    return [0, 0];
  };

  const out: Point[] = [];
  for (let i = 0; i < 4; i++) {
    const previous = corners[(i + 3) % 4]!;
    const current = corners[i]!;
    const next = corners[(i + 1) % 4]!;
    const first = normal(previous, current);
    const second = normal(current, next);
    const mx = first[0] + second[0];
    const my = first[1] + second[1];
    const length = Math.hypot(mx, my);
    if (length <= 1e-4 || !Number.isFinite(length)) {
      out.push(fallback(current));
      continue;
    }
    const ux = mx / length;
    const uy = my / length;
    const dot = ux * first[0] + uy * first[1];
    if (dot < 0.25) {
      out.push(fallback(current));
      continue;
    }
    const miter = distance / dot;
    const candidate = { x: current.x + ux * miter, y: current.y + uy * miter };
    out.push(Number.isFinite(candidate.x) && Number.isFinite(candidate.y) ? candidate : fallback(current));
  }
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

/** Minimal path sink shared by CanvasRenderingContext2D and mock contexts. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
}

/** Build a quad path; `radius > 0` rounds each corner with a quadratic curve. */
export function roundedQuadPath(path: PathSink, corners: Corners, radius: number): void {
  if (!Number.isFinite(radius) || radius <= 0) {
    path.moveTo(corners[0].x, corners[0].y);
    path.lineTo(corners[1].x, corners[1].y);
    path.lineTo(corners[2].x, corners[2].y);
    path.lineTo(corners[3].x, corners[3].y);
    path.closePath();
    return;
  }
  const points: Point[] = new Array<Point>(8);
  for (let i = 0; i < 4; i++) {
    const previous = corners[(i + 3) % 4]!;
    const current = corners[i]!;
    const next = corners[(i + 1) % 4]!;
    const incoming = Math.max(Math.hypot(previous.x - current.x, previous.y - current.y), 1e-4);
    const outgoing = Math.max(Math.hypot(next.x - current.x, next.y - current.y), 1e-4);
    const r = Math.min(radius, incoming * 0.5, outgoing * 0.5);
    points[i * 2] = {
      x: current.x + ((previous.x - current.x) / incoming) * r,
      y: current.y + ((previous.y - current.y) / incoming) * r,
    };
    points[i * 2 + 1] = {
      x: current.x + ((next.x - current.x) / outgoing) * r,
      y: current.y + ((next.y - current.y) / outgoing) * r,
    };
  }
  const start = points[0]!;
  path.moveTo(start.x, start.y);
  for (let i = 0; i < 4; i++) {
    const current = corners[i]!;
    const after = points[i * 2 + 1]!;
    path.quadraticCurveTo(current.x, current.y, after.x, after.y);
    const next = (i + 1) % 4;
    const before = points[next * 2]!;
    path.lineTo(before.x, before.y);
  }
  path.closePath();
}

/** Build a rounded rectangle path with clamp-safe radius. */
export function roundedRectPath(path: PathSink, rect: Rect, radius: number): void {
  const r =
    Number.isFinite(radius) && Number.isFinite(rect.w) && Number.isFinite(rect.h)
      ? clamp(radius, 0, Math.min(rect.w, rect.h) * 0.5)
      : 0;
  if (r <= 0) {
    path.moveTo(rect.x, rect.y);
    path.lineTo(rect.x + rect.w, rect.y);
    path.lineTo(rect.x + rect.w, rect.y + rect.h);
    path.lineTo(rect.x, rect.y + rect.h);
    path.closePath();
    return;
  }
  const x = rect.x;
  const y = rect.y;
  const w = rect.w;
  const h = rect.h;
  path.moveTo(x + r, y);
  path.lineTo(x + w - r, y);
  path.quadraticCurveTo(x + w, y, x + w, y + r);
  path.lineTo(x + w, y + h - r);
  path.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  path.lineTo(x + r, y + h);
  path.quadraticCurveTo(x, y + h, x, y + h - r);
  path.lineTo(x, y + r);
  path.quadraticCurveTo(x, y, x + r, y);
  path.closePath();
}

function intersectsRect(a: Rect, b: Rect): boolean {
  return (
    a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0 && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

function fillPolygon(ctx: CanvasRenderingContext2D, corners: Corners, color: Color, clip: Rect): void {
  if (!intersectsRect(cornersBounds(corners), clip)) return;
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  ctx.lineTo(corners[1].x, corners[1].y);
  ctx.lineTo(corners[2].x, corners[2].y);
  ctx.lineTo(corners[3].x, corners[3].y);
  ctx.closePath();
  ctx.fillStyle = css(color);
  ctx.fill();
}

function fillRoundedQuad(
  ctx: CanvasRenderingContext2D,
  corners: Corners,
  radius: number,
  color: Color,
  clip: Rect,
): void {
  if (!intersectsRect(cornersBounds(corners), clip)) return;
  ctx.beginPath();
  roundedQuadPath(ctx, corners, radius);
  ctx.fillStyle = css(color);
  ctx.fill();
}

function fillRoundedRect(ctx: CanvasRenderingContext2D, rect: Rect, radius: number, color: Color, clip: Rect): void {
  if (!intersectsRect(rect, clip)) return;
  ctx.beginPath();
  roundedRectPath(ctx, rect, radius);
  ctx.fillStyle = css(color);
  ctx.fill();
}

function resolveTrailTail(config: CaretFxConfig, theme: CaretTheme): Color | null {
  const raw = config.trailGradientColor.trim();
  if (!raw) return null;
  if (raw.toLowerCase() === "accent") return theme.accent;
  return parseColor(raw) ?? theme.accent;
}

function resolveGlowColor(config: CaretFxConfig, current: Color): Color {
  const raw = config.glowColor.trim();
  if (!raw) return current;
  return parseColor(raw) ?? current;
}

function speedTintedColor(base: Color, energy: number, config: CaretFxConfig, opt: PaintOptions): Color {
  const strength = clamp(config.speedTint, 0, 1);
  if (strength <= 0 || energy <= 0 || opt.reduced) return base;
  const tint = resolveTrailTail(config, opt.theme) ?? opt.theme.accent;
  return mix(base, tint, clamp(strength * energy * 0.65, 0, 0.65));
}

function fillGradientQuad(
  ctx: CanvasRenderingContext2D,
  corners: Corners,
  radius: number,
  direction: [number, number],
  color: Color,
  tail: Color | null,
  clip: Rect,
): void {
  const bounds = cornersBounds(corners);
  if (!intersectsRect(bounds, clip)) return;
  const dir = normalizedDirection(direction) ?? ([0, 1] as [number, number]);
  const cx = bounds.x + bounds.w * 0.5;
  const cy = bounds.y + bounds.h * 0.5;
  const half = (Math.abs(dir[0]) * bounds.w + Math.abs(dir[1]) * bounds.h) * 0.5;
  if (!(half > 1e-4) || !Number.isFinite(half)) {
    fillRoundedQuad(ctx, corners, radius, color, clip);
    return;
  }
  const gradient = ctx.createLinearGradient(
    cx - dir[0] * half,
    cy - dir[1] * half,
    cx + dir[0] * half,
    cy + dir[1] * half,
  );
  if (tail) {
    gradient.addColorStop(0, css(withAlpha(tail, tail.a * 0.35)));
    gradient.addColorStop(0.35, css(withAlpha(tail, tail.a * 0.12)));
    gradient.addColorStop(0.5, css(withAlpha(color, color.a * 0.65)));
    gradient.addColorStop(1, css(color));
  } else {
    gradient.addColorStop(0, css(withAlpha(color, color.a * 0.35)));
    gradient.addColorStop(1, css(color));
  }
  ctx.beginPath();
  roundedQuadPath(ctx, corners, radius);
  ctx.fillStyle = gradient;
  ctx.fill();
}

function drawTrail(
  ctx: CanvasRenderingContext2D,
  corners: Corners,
  direction: [number, number],
  color: Color,
  alphaScale: number,
  gradientEnabled: boolean,
  core: number,
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  if (!(alphaScale > 0) || !Number.isFinite(alphaScale)) return;
  const taper = opt.reduced ? 0 : clamp(config.trailTaper, 0, 1);
  const tapered = taperQuad(corners, direction, taper);
  const round = clamp(config.roundCaps, 0, 1);
  const bounds = cornersBounds(tapered);
  if (!(bounds.w > 0 && bounds.h > 0) || !intersectsRect(bounds, clip)) return;
  const base = withAlpha(color, clamp(color.a * alphaScale, 0, 1));
  const outer = core > 0 ? withAlpha(base, clamp(base.a * (1 - 0.35 * core), 0, 1)) : base;
  const radius = round * Math.min(bounds.w, bounds.h) * 0.25;
  if (!gradientEnabled) {
    if (radius > 0) fillRoundedQuad(ctx, tapered, radius, outer, clip);
    else fillPolygon(ctx, tapered, outer, clip);
  } else {
    fillGradientQuad(ctx, tapered, radius, direction, outer, resolveTrailTail(config, opt.theme), clip);
  }
  if (core > 0) {
    const inner = narrowQuad(tapered, direction, 1 - 0.68 * core);
    const innerBounds = cornersBounds(inner);
    if (!(innerBounds.w > 0 && innerBounds.h > 0)) return;
    const innerRadius = round * Math.min(innerBounds.w, innerBounds.h) * 0.25 * (1 - 0.4 * core);
    const bright = mix(color, WHITE, 0.22 * core);
    const innerColor = withAlpha(bright, clamp(color.a * alphaScale, 0, 1));
    if (innerRadius > 0) fillRoundedQuad(ctx, inner, innerRadius, innerColor, clip);
    else fillPolygon(ctx, inner, innerColor, clip);
  }
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  corners: Corners,
  color: Color,
  energy: number,
  afterglow: number,
  breath: number,
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  if (opt.reduced) return;
  const base = clamp(config.glow, 0, 2);
  const momentum = clamp(config.momentum, 0, 2);
  const afterglowStrength = clamp(config.afterglow, 0, 2);
  const strengthRaw = base * (1 + momentum * energy * 0.8) + afterglowStrength * afterglow + breath * 0.32;
  if (!(strengthRaw > 0)) return;
  const adaptive = clamp(config.adaptiveGlow, 0, 1);
  let themeScale = opt.theme.dark ? 1.25 : 0.9;
  if (adaptive > 0) {
    if (opt.theme.dark) themeScale += 0.35 * adaptive;
    else themeScale *= 1 - 0.45 * adaptive;
  }
  const strength = clamp(strengthRaw * themeScale, 0, 1);
  if (!(strength > 0)) return;
  const glowColor = resolveGlowColor(config, color);
  const quality = Number.isFinite(opt.quality) ? opt.quality : 1;
  const layers: readonly [number, number][] =
    quality >= 0.75
      ? [
          [3, 0.15],
          [2, 0.3],
          [1, 0.5],
        ]
      : quality >= 0.45
        ? [
            [2, 0.3],
            [1, 0.5],
          ]
        : [[1, 0.5]];
  for (const [offset, weight] of layers) {
    const expanded = offsetConvexQuad(corners, offset);
    const bounds = cornersBounds(expanded);
    if (!intersectsRect(bounds, clip)) continue;
    const alpha = Math.min(glowColor.a * strength * weight, 1);
    fillPolygon(ctx, expanded, withAlpha(glowColor, alpha), clip);
  }
}

function drawAfterimages(
  ctx: CanvasRenderingContext2D,
  afterimages: CaretPose["afterimages"][number][],
  color: Color,
  boost: number,
  clip: Rect,
): void {
  for (let i = afterimages.length - 1; i >= 0; i--) {
    const image = afterimages[i];
    if (!image) continue;
    const alpha = clamp(color.a * image.alpha * boost, 0, 1);
    fillPolygon(ctx, image.corners, withAlpha(color, alpha), clip);
  }
}

function outlineEdges(block: Rect): Rect[] {
  return [
    { x: block.x, y: block.y, w: block.w, h: 1 },
    { x: block.x, y: block.y + block.h - 1, w: block.w, h: 1 },
    { x: block.x, y: block.y, w: 1, h: block.h },
    { x: block.x + block.w - 1, y: block.y, w: 1, h: block.h },
  ];
}

function drawHighlight(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  style: CaretStyle,
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  if (style === "hollow") return;
  const strength = clamp(config.highlight, 0, 1);
  if (strength <= 0) return;
  const themeScale = opt.theme.dark ? 1 : 0.55;
  const white = withAlpha(WHITE, clamp(0.45 * strength * themeScale, 0, 1));
  if (style === "line") {
    const inset = Math.max(rect.w * 0.3, 0.3);
    const inner: Rect = {
      x: rect.x + inset,
      y: rect.y + 0.5,
      w: Math.max(rect.w - inset * 2, 0.4),
      h: Math.max(rect.h - 1, 0.5),
    };
    fillRoundedRect(ctx, inner, 1, white, clip);
  } else if (style === "block") {
    const top: Rect = {
      x: rect.x + 1,
      y: rect.y + 1,
      w: Math.max(rect.w - 2, 0.5),
      h: clamp(rect.h * 0.08, 1, 2),
    };
    const left: Rect = {
      x: rect.x + 1,
      y: rect.y + 1,
      w: clamp(rect.w * 0.08, 1, 2),
      h: Math.max(rect.h - 2, 0.5),
    };
    fillRoundedRect(ctx, top, 1, white, clip);
    fillRoundedRect(ctx, left, 1, white, clip);
  } else {
    const inner: Rect = {
      x: rect.x + 0.5,
      y: rect.y + rect.h * 0.25,
      w: Math.max(rect.w - 1, 0.5),
      h: Math.max(rect.h * 0.35, 0.4),
    };
    fillRoundedRect(ctx, inner, 1, white, clip);
  }
}

function drawTargetShape(
  ctx: CanvasRenderingContext2D,
  pose: CaretPose,
  color: Color,
  stretch: number,
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  const rect = stretchRect(pose.rect, pose.direction, stretch);
  const round = clamp(config.roundCaps, 0, 1);
  switch (pose.style) {
    case "line":
      fillRoundedRect(ctx, rect, 1, color, clip);
      drawHighlight(ctx, rect, pose.style, config, opt, clip);
      break;
    case "underline": {
      const radius = round > 0 ? round * rect.h * 0.5 : 0;
      fillRoundedRect(ctx, rect, radius, color, clip);
      drawHighlight(ctx, rect, pose.style, config, opt, clip);
      break;
    }
    case "block": {
      // OpenIDEA's block caret is translucent and cannot redraw the covered glyph.
      const radius = round > 0 ? 1 + round * Math.max(Math.min(rect.w, rect.h) * 0.18 - 1, 0) : 1;
      const body = withAlpha(color, clamp(color.a * 0.55, 0, 1));
      fillRoundedRect(ctx, rect, radius, body, clip);
      drawHighlight(ctx, rect, pose.style, config, opt, clip);
      break;
    }
    case "hollow":
      for (const edge of outlineEdges(rect)) fillRoundedRect(ctx, edge, 0, color, clip);
      break;
  }
}

function drawRipple(
  ctx: CanvasRenderingContext2D,
  poses: CaretPose[],
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  const strength = clamp(config.clickRipple, 0, 2);
  if (strength <= 0 || opt.reduced) return;
  const ripple = opt.ripple;
  if (!ripple) return;
  if (!Number.isFinite(ripple.x) || !Number.isFinite(ripple.y) || !Number.isFinite(ripple.ageSec)) return;
  const life = 0.22;
  if (ripple.ageSec < 0 || ripple.ageSec >= life) return;
  const progress = clamp(ripple.ageSec / life, 0, 1);
  const ease = 1 - (1 - progress) * (1 - progress);

  const primaries = poses.filter((p) => p.primary);
  const candidates = primaries.length > 0 ? primaries : poses;
  let chosen: CaretPose | undefined;
  let best = Infinity;
  for (const candidate of candidates) {
    const px = candidate.rect.x + candidate.rect.w * 0.5;
    const py = candidate.rect.y + candidate.rect.h * 0.5;
    const d = (px - ripple.x) * (px - ripple.x) + (py - ripple.y) * (py - ripple.y);
    if (d < best) {
      best = d;
      chosen = candidate;
    }
  }
  const pose = chosen;
  const cx = pose ? pose.rect.x + pose.rect.w * 0.5 : ripple.x;
  const cy = pose ? pose.rect.y + pose.rect.h * 0.5 : ripple.y;
  const base = pose ? pose.rect.h * 0.42 : 0;
  const max = base + 10 + 16 * strength;
  const radius = base + (max - base) * ease;
  if (!(radius > 0) || !Number.isFinite(radius)) return;
  const alpha = clamp((1 - progress) * (1 - progress) * 0.9 * Math.min(strength, 1.5), 0, 1);
  const color = withAlpha(opt.theme.caret, clamp(opt.theme.caret.a * alpha, 0, 1));
  const width = 1 + 0.55 * Math.min(strength, 1.5);
  const pad = radius + width * 0.5 + 2;
  if (!intersectsRect({ x: cx - pad, y: cy - pad, w: pad * 2, h: pad * 2 }, clip)) return;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.strokeStyle = css(color);
  ctx.lineWidth = width;
  ctx.stroke();
}

function paintPose(
  ctx: CanvasRenderingContext2D,
  pose: CaretPose,
  config: CaretFxConfig,
  opt: PaintOptions,
  clip: Rect,
): void {
  const target = pose.rect;
  const moving =
    pose.corners !== undefined ||
    pose.afterimages.some((image) => image !== null) ||
    pose.chain.some((image) => image !== null) ||
    pose.afterglow > 0;
  const visibility = moving ? 1 : clamp(opt.blinkAlpha, 0, 1);
  if (!moving && visibility <= 0) return;

  const base = opt.theme.caret;
  const energy = Number.isFinite(pose.energy) ? pose.energy : 0;
  const tinted = speedTintedColor(base, energy, config, opt);
  let color = withAlpha(tinted, clamp(tinted.a * pose.opacity * visibility, 0, 1));
  const breath = clamp(opt.breath, 0, 1);
  if (breath > 0 && !moving && visibility > 0) {
    const dim = 1 - 0.48 * breath;
    color = withAlpha(color, color.a * dim);
  }
  const stretch = opt.reduced ? 0 : clamp(config.stretch, 0, 1) * energy;
  const stretched = pose.corners ? stretchQuad(pose.corners, pose.direction, stretch) : undefined;
  const momentum = clamp(config.momentum, 0, 2);
  const trailTaper = opt.reduced ? 0 : clamp(config.trailTaper, 0, 1);
  const trailVisible = !opt.reduced && config.trail && clamp(config.trailSize, 0, 3) > 0;

  if (!opt.reduced) {
    let glowCorners: Corners | undefined;
    if (stretched) glowCorners = taperQuad(stretched, pose.direction, trailTaper);
    else if (pose.afterglow > 0 || breath > 0) glowCorners = rectCorners(target);
    if (glowCorners) {
      drawGlow(ctx, glowCorners, color, energy, pose.afterglow, breath, config, opt, clip);
    }
  }

  if (trailVisible) {
    for (let i = pose.chain.length - 1; i >= 0; i--) {
      const image = pose.chain[i];
      if (!image) continue;
      drawTrail(ctx, image.corners, pose.direction, color, image.alpha, false, 0, config, opt, clip);
    }
  }

  const boost = 1 + momentum * energy * 0.6;
  drawAfterimages(ctx, pose.afterimages, color, boost, clip);

  if (stretched) {
    if (trailVisible) {
      const core = clamp(config.trailCore, 0, 1);
      drawTrail(ctx, stretched, pose.direction, color, 1, config.trailGradient, core, config, opt, clip);
    }
    if (cornersOverlapTarget(target, stretched)) {
      drawTargetShape(ctx, pose, color, stretch, config, opt, clip);
    }
  } else {
    drawTargetShape(ctx, pose, color, stretch, config, opt, clip);
  }
}

/**
 * Paint one caret animation frame onto a Canvas 2D context. The canvas is
 * cleared, transformed to `opt.scale`, clipped to the CSS-pixel canvas bounds
 * and then drawn in CSS pixels.
 */
export function paintCaretFrame(
  ctx: CanvasRenderingContext2D,
  frame: CaretFrame,
  config: CaretFxConfig,
  opt: PaintOptions,
): void {
  const width = Number.isFinite(opt.width) && opt.width > 0 ? opt.width : 0;
  const height = Number.isFinite(opt.height) && opt.height > 0 ? opt.height : 0;
  const scale = Number.isFinite(opt.scale) && opt.scale > 0 ? opt.scale : 1;
  const clip: Rect = { x: 0, y: 0, w: width, h: height };

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width * scale, height * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (width > 0 && height > 0) {
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();

    const fadeColor = opt.theme.caret;
    for (const fade of frame.fades) {
      fillPolygon(ctx, fade.corners, withAlpha(fadeColor, clamp(fadeColor.a * fade.alpha, 0, 1)), clip);
    }
    for (const pose of frame.poses) {
      paintPose(ctx, pose, config, opt, clip);
    }
    drawRipple(ctx, frame.poses, config, opt, clip);
  }
  ctx.restore();
}
