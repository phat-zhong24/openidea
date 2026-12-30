import type { Color } from "./types";

const clamp01 = (v: number): number => (Number.isNaN(v) ? 0 : Math.min(1, Math.max(0, v)));

/** Hex values for the basic CSS named colours. */
const NAMED_HEX: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  lime: "#00ff00",
  blue: "#0000ff",
  yellow: "#ffff00",
  cyan: "#00ffff",
  aqua: "#00ffff",
  magenta: "#ff00ff",
  fuchsia: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  maroon: "#800000",
  olive: "#808000",
  teal: "#008080",
  navy: "#000080",
  purple: "#800080",
  orange: "#ffa500",
  pink: "#ffc0cb",
  brown: "#a52a2a",
};

function parseHex(input: string): Color | null {
  const h = input.slice(1);
  if (!/^[0-9a-f]+$/.test(h)) return null;
  if (h.length === 3 || h.length === 4) {
    const r = parseInt(h.charAt(0).repeat(2), 16) / 255;
    const g = parseInt(h.charAt(1).repeat(2), 16) / 255;
    const b = parseInt(h.charAt(2).repeat(2), 16) / 255;
    const a = h.length === 4 ? parseInt(h.charAt(3).repeat(2), 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (h.length === 6 || h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return null;
}

const NUMBER = /^([+-]?(?:\d+\.?\d*|\.\d+))(%)?$/;

/** Split `rgb()`/`hsl()` arguments in either comma or space/slash notation. */
function functionArgs(inner: string): { tokens: [string, string, string]; alpha?: string } | null {
  const slash = inner.split("/");
  if (slash.length > 2) return null;
  const rawColor = (slash[0] ?? "").trim();
  if (!rawColor || rawColor.startsWith(",") || rawColor.endsWith(",") || /,\s*,/.test(rawColor)) return null;
  const colorPart = rawColor.replace(/,/g, " ");
  const tokens = colorPart.split(/\s+/);
  let alpha: string | undefined;
  if (slash.length === 2) {
    alpha = (slash[1] ?? "").trim();
    if (!alpha || /\s/.test(alpha)) return null;
  }
  if (alpha === undefined && tokens.length === 4) alpha = tokens.pop();
  if (tokens.length !== 3) return null;
  const [t0, t1, t2] = tokens;
  if (t0 === undefined || t1 === undefined || t2 === undefined) return null;
  return { tokens: [t0, t1, t2], alpha };
}

function parseRgbChannel(token: string): number | null {
  const m = NUMBER.exec(token);
  const raw = m?.[1];
  if (!m || raw === undefined) return null;
  const value = parseFloat(raw);
  return clamp01(m[2] ? value / 100 : value / 255);
}

function parseAlpha(token: string | undefined): number | null {
  if (token === undefined) return 1;
  const m = NUMBER.exec(token);
  const raw = m?.[1];
  if (!m || raw === undefined) return null;
  const value = parseFloat(raw);
  return clamp01(m[2] ? value / 100 : value);
}

function parseHue(token: string): number | null {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(token);
  const raw = m?.[1];
  if (!m || raw === undefined) return null;
  const value = parseFloat(raw);
  const unit = m[2] ?? "deg";
  let degrees = value;
  if (unit === "rad") degrees = (value * 180) / Math.PI;
  else if (unit === "grad") degrees = value * 0.9;
  else if (unit === "turn") degrees = value * 360;
  const normalized = ((degrees % 360) + 360) % 360;
  return Number.isFinite(normalized) ? normalized : null;
}

function parsePercent(token: string): number | null {
  const m = NUMBER.exec(token);
  const raw = m?.[1];
  if (!m || raw === undefined) return null;
  return clamp01(parseFloat(raw) / 100);
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) [r1, g1, b1] = [c, x, 0];
  else if (hp < 2) [r1, g1, b1] = [x, c, 0];
  else if (hp < 3) [r1, g1, b1] = [0, c, x];
  else if (hp < 4) [r1, g1, b1] = [0, x, c];
  else if (hp < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const m = l - c / 2;
  return { r: clamp01(r1 + m), g: clamp01(g1 + m), b: clamp01(b1 + m) };
}

/**
 * Parse a CSS colour into RGBA with 0..1 channels. Supports `#rgb`, `#rgba`,
 * `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()`, `hsl()`/`hsla()`, `transparent`
 * and basic named colours. Pure: never touches the DOM or canvas.
 */
export function parseColor(css: string): Color | null {
  const s = css.trim().toLowerCase();
  if (!s) return null;
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (s.startsWith("#")) return parseHex(s);

  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s);
  if (fn) {
    const name = fn[1];
    const inner = fn[2];
    if (name === undefined || inner === undefined) return null;
    const args = functionArgs(inner);
    if (!args) return null;
    const alpha = parseAlpha(args.alpha);
    if (alpha === null) return null;
    if (name.startsWith("rgb")) {
      const r = parseRgbChannel(args.tokens[0]);
      const g = parseRgbChannel(args.tokens[1]);
      const b = parseRgbChannel(args.tokens[2]);
      if (r === null || g === null || b === null) return null;
      return { r, g, b, a: alpha };
    }
    const h = parseHue(args.tokens[0]);
    const sat = parsePercent(args.tokens[1]);
    const light = parsePercent(args.tokens[2]);
    if (h === null || sat === null || light === null) return null;
    const rgb = hslToRgb(h, sat, light);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: alpha };
  }

  const named = NAMED_HEX[s];
  return named ? parseHex(named) : null;
}

/** Linear interpolation between two colours (all channels including alpha). */
export function mix(a: Color, b: Color, t: number): Color {
  const k = Number.isFinite(t) ? clamp01(t) : 0;
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
    a: a.a + (b.a - a.a) * k,
  };
}

/** Copy `c` with alpha replaced by `alpha` (clamped to 0..1). */
export function withAlpha(c: Color, alpha: number): Color {
  return { r: c.r, g: c.g, b: c.b, a: clamp01(alpha) };
}

/** Render a colour as a Canvas-compatible `rgba(r, g, b, a)` string. */
export function css(c: Color): string {
  const channels = [c.r, c.g, c.b].map((v) => (Number.isNaN(v) ? 0 : Math.round(clamp01(v) * 255))).join(", ");
  const a = Number.isNaN(c.a) ? 0 : clamp01(c.a);
  return `rgba(${channels}, ${Math.round(a * 10000) / 10000})`;
}

/** Simple perceptual luminance (same weights as Winc: 0.2126 R + 0.7152 G + 0.0722 B). */
export function relativeLuminance(color: Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

/**
 * Winc's cursor auto-contrast rule: compare the caret luminance against the
 * background luminance; when the contrast ratio is below 4.5, push the caret
 * toward black on light backgrounds or white on dark backgrounds. The push is
 * scaled by `strength * deficit`, where `deficit = 1 - contrast / 4.5`, so a
 * strength of 0 leaves the colour untouched and 1 applies the full correction.
 * Alpha is preserved.
 */
export function autoContrast(caret: Color, background: Color, strength: number): Color {
  const fg = relativeLuminance(caret);
  const bg = relativeLuminance(background);
  const target = bg > 0.5 ? 0 : 1;
  const contrast = fg > bg ? (fg + 0.05) / (bg + 0.05) : (bg + 0.05) / (fg + 0.05);
  const deficit = clamp01(1 - contrast / 4.5);
  const k = clamp01((Number.isFinite(strength) ? strength : 0) * deficit);
  if (k <= 0) return { r: caret.r, g: caret.g, b: caret.b, a: caret.a };
  return {
    r: caret.r + (target - caret.r) * k,
    g: caret.g + (target - caret.g) * k,
    b: caret.b + (target - caret.b) * k,
    a: caret.a,
  };
}
